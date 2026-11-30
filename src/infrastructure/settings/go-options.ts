import type { SqlTransaction } from '../database/database.types.js';
import type { SecretsService } from '../../common/secrets.service.js';

/** GO_OPTIONS_LOCK串行化同一库的设置/价格/元数据清理事务，固定锁顺序先设置再目录。 */
export const GO_OPTIONS_LOCK = 739201003;

/**
 * 从独立Nest库读取已加密的Go设置，不回退连接Go服务或原库。
 * @param client 当前事务或唯一连接池的参数化查询入口。
 * @param secrets 部署密钥持有者。
 * @returns 原Go key→string映射，未保存的选项不出现在结果中。
 * @throws 密文损坏/部署密钥错误时拒绝读取，禁止退回虚假默认。
 */
export async function readGoOptions(client: Pick<SqlTransaction, 'query'>, secrets: SecretsService): Promise<Record<string, string>> {
  // rows 不向日志或HTTP暴露，其值即使是普通设置也统一加密保存。
  const rows = (await client.query("SELECT key,value FROM gateway_settings WHERE key LIKE 'go.option.%' ORDER BY key")).rows;
  const options: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const row of rows) {
    // wrapper 必须是版本化加密包装；不能把损坏数据当作公开字符串返回。
    const wrapper = row.value as { ciphertext?: unknown };
    if (!wrapper || typeof wrapper.ciphertext !== 'string') throw new Error('Invalid encrypted option');
    options[String(row.key).slice('go.option.'.length)] = secrets.decrypt(wrapper.ciphertext);
  }
  return options;
}

/**
 * 在调用方已持有GO_OPTIONS_LOCK的事务中更新选项；只改指定键。
 * @param client 同一事务查询入口。
 * @param secrets 服务端加密服务。
 * @param values 原Go键名和字符串值，不接受undefined或任意对象隐式转换。
 * @returns 指定选项原子写入后完成；不会直接修改业务额度。
 * @throws 任一键/值非法或数据库异常则交调用方回滚。
 */
export async function writeGoOptions(client: Pick<SqlTransaction, 'query'>, secrets: SecretsService, values: Record<string, string>): Promise<void> {
  for (const [key, value] of Object.entries(values)) {
    if (!key || key.length > 256 || typeof value !== 'string' || Buffer.byteLength(value) > 2 * 1024 * 1024) throw new Error('Invalid option value');
    // encoded 仅保存AES-GCM包装，任何配置明文都不会写入JSONB。
    const encoded = JSON.stringify({ ciphertext: secrets.encrypt(value) });
    await client.query('INSERT INTO gateway_settings(key,value) VALUES($1,$2::jsonb) ON CONFLICT(key) DO UPDATE SET value=excluded.value', [`go.option.${key}`, encoded]);
  }
}
