import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import { integer, object, string, unsupported, type Input } from '../../common/input.js';
import { planPriorityMove, priorityRevision, type PriorityItem, type PriorityMove } from './channel-priority.js';
import { channelConfigured, editableChannel, parseChannelInput } from './channel.input.js';
import { SecretsService } from '../../common/secrets.service.js';

/** 不涉及协议调用的渠道管理事务：优先级、批量、标签、复制和一致性检查。 */
@Injectable()
export class ChannelOperationsService {
  /**
   * 注入同一数据库服务，避免批量操作跨独立连接造成部分成功。
   * @param database 带事务的PostgreSQL访问服务。
   * @param secrets 仅供重新校验配置时保留现有密文，不将明文带入批量响应。
   */
  constructor(private readonly database: DatabaseService, private readonly secrets: SecretsService) {}

  /**
   * 返回当前真实的无重试/鉴权失败禁用策略，支持渠道auto_ban叠加。
   * @param query 前端可选auto_ban布尔文本。
   * @returns 当前执行策略，不伪称存在尚未接入的通用重试规则引擎。
   */
  ops(query: Record<string, string>) {
    if (query.auto_ban !== undefined && query.auto_ban !== 'true' && query.auto_ban !== 'false') throw new BadRequestException('Invalid auto_ban');
    return { retry_times: 0, request_policy: { automatic_disable: query.auto_ban !== 'false', source: query.auto_ban === 'false' ? 'channel' : 'gateway_401_403_only' } };
  }

  /**
   * 读取全局优先级版本，不包含密钥或其他渠道配置。
   * @returns 按ID升序排列的完整快照和空changes。
   */
  async priorityOrder() {
    // records 仅选路由优先级；BIGINT安全转换在生成revision之前完成。
    const records = await this.database.query('SELECT id,priority FROM channels ORDER BY id');
    const items = this.priorityItems(records.rows);
    return { revision: priorityRevision(items), items, changes: [] };
  }

  /**
   * 规范化数据库快照，空优先级保持null。
   * @param rows SELECT id,priority的原始结果。
   * @returns 可无损序列化的ID/优先级数组。
   */
  private priorityItems(rows: Record<string, unknown>[]): PriorityItem[] {
    return rows.map(row => ({ id: integer(Number(row.id), 0, 1), priority: row.priority === null ? null : integer(Number(row.priority), 0, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER) }));
  }

  /**
   * 在事务中检查完整revision，预览只计算，提交锁定所有现存渠道并原子写入。
   * @param input 前端PriorityMove请求，包含revision和移动或restore。
   * @returns 新快照及可逆修改；预览和相同提交产生完全相同结果。
   * @throws ConflictException 版本或撤销previous过时；BadRequestException 输入非法。
   */
  async reorder(input: Input) {
    // move 保持Go原字段语义，禁止将字符串布尔值当作preview执行。
    if (input.preview !== undefined && typeof input.preview !== 'boolean') throw new BadRequestException('Invalid priority preview');
    const move: PriorityMove = { revision: string(input, 'revision', undefined, 128), preview: input.preview === true };
    if (input.id !== undefined) move.id = integer(input.id, 0, 1);
    if (input.target_id !== undefined) move.target_id = integer(input.target_id, 0, 1);
    if (input.position !== undefined) move.position = string(input, 'position');
    if (input.restore !== undefined) {
      if (!Array.isArray(input.restore) || input.restore.length > 10000) throw new BadRequestException('Invalid priority restore');
      move.restore = input.restore.map(value => {
        const change = object(value);
        if (change.previous === undefined || change.priority === undefined) throw new BadRequestException('Invalid priority restore');
        return { id: integer(change.id, 0, 1), previous: change.previous === null ? null : integer(change.previous, 0, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER), priority: change.priority === null ? null : integer(change.priority, 0, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER) };
      });
    }
    return this.database.transaction(async client => {
      // preview与Go一样不锁；写入时行锁串行化两个相同revision的并发提交。
      const records = await client.query(`SELECT id,priority FROM channels ORDER BY id${move.preview ? '' : ' FOR UPDATE'}`);
      const items = this.priorityItems(records.rows);
      if (move.revision !== priorityRevision(items)) throw new ConflictException('Channel priorities changed. Refresh and try again.');
      const changes = planPriorityMove(items, move);
      const byId = new Map(items.map(item => [item.id, item]));
      for (const change of changes) {
        byId.get(change.id)!.priority = change.priority;
        if (!move.preview) await client.query('UPDATE channels SET priority=$2 WHERE id=$1', [change.id, change.priority]);
      }
      return { revision: priorityRevision(items), items, changes };
    });
  }

  /**
   * 校验有界主键列表，重复项只处理一次。
   * @param input 前端ids字段。
   * @returns 非空唯一正整数列表，最多1000项。
   */
  private ids(input: unknown): number[] {
    if (!Array.isArray(input) || input.length < 1 || input.length > 1000) throw new BadRequestException('ids must contain 1..1000 channels');
    return [...new Set(input.map(value => integer(value, 0, 1)))];
  }

  /**
   * 批量启停、设标签或删除，只在所有目标存在时原子执行。
   * @param input 包含ids和对应status/tag的前端请求。
   * @param action 控制器固定选择的操作，不来自任意客户端SQL。
   * @returns 实际修改的唯一渠道数量。
   */
  async batch(input: Input, action: 'status' | 'tag' | 'delete'): Promise<number> {
    const ids = this.ids(input.ids);
    const status = action === 'status' ? input.status === 0 ? 2 : integer(input.status, -1, 1, 2) : undefined;
    const tag = action === 'tag' ? string({ tag: input.tag ?? '' }, 'tag', '', 128) : undefined;
    return this.database.transaction(async client => {
      const records = await client.query('SELECT id FROM channels WHERE id=ANY($1::bigint[]) ORDER BY id FOR UPDATE', [ids]);
      if (records.rowCount !== ids.length) throw new NotFoundException('One or more channels were not found');
      if (action === 'delete') await client.query('DELETE FROM channels WHERE id=ANY($1::bigint[])', [ids]);
      else if (action === 'status') await client.query('UPDATE channels SET status=$2 WHERE id=ANY($1::bigint[])', [ids, status]);
      else await client.query("UPDATE channels SET payload=jsonb_set(payload,'{tag}',to_jsonb($2::text),true) WHERE id=ANY($1::bigint[])", [ids, tag]);
      return ids.length;
    });
  }

  /**
   * 删除全部手动或自动禁用渠道，保留历史账务引用ID。
   * @returns 实际删除条数；没有禁用渠道时为0。
   */
  async deleteDisabled(): Promise<number> { return (await this.database.query('DELETE FROM channels WHERE status<>1')).rowCount ?? 0; }

  /**
   * 复制渠道和加密凭证，默认重置余额与用量；不向响应暴露密文。
   * @param channelId root明确指定的源渠道。
   * @param query 可选suffix和reset_balance。
   * @returns 新渠道主键。
   */
  async copy(channelId: number, query: Record<string, string>): Promise<{ id: number }> {
    const suffix = string(query, 'suffix', '_copy', 64);
    if (query.reset_balance !== undefined && !['true', 'false'].includes(query.reset_balance)) throw new BadRequestException('Invalid reset_balance');
    const row = (await this.database.query('SELECT name FROM channels WHERE id=$1', [channelId])).rows[0];
    if (!row) throw new NotFoundException('Channel not found');
    if (String(row.name).length + suffix.length > 128) throw new BadRequestException('Copied channel name is too long');
    const result = await this.database.query("INSERT INTO channels(type,name,status,key_ciphertext,base_url,models,group_names,priority,payload) SELECT type,name||$2,status,key_ciphertext,base_url,models,group_names,priority,CASE WHEN $3::boolean THEN payload||'{\"balance\":0,\"used_quota\":0,\"balance_detail\":null}'::jsonb ELSE payload END FROM channels WHERE id=$1 RETURNING id", [channelId, suffix, query.reset_balance !== 'false']);
    if (!result.rows[0]) throw new NotFoundException('Channel not found');
    return { id: Number(result.rows[0].id) };
  }

  /**
   * 返回标签下模型数最多渠道的CSV，沿用Go原接口的最长列表语义。
   * @param tag 非空标签名。
   * @returns CSV模型字符串，无匹配渠道为空字符串。
   */
  async tagModels(tag: string): Promise<string> {
    string({ tag }, 'tag', undefined, 128);
    const row = (await this.database.query("SELECT models FROM channels WHERE payload->>'tag'=$1 ORDER BY cardinality(models) DESC,id ASC LIMIT 1", [tag])).rows[0];
    return row ? (row.models as string[]).join(',') : '';
  }

  /**
   * 启停标签下全部渠道。
   * @param tag 标签名。
   * @param status 控制器固定Go状态2或1。
   * @returns 实际更新数量，不存在标签时为0。
   */
  async tagStatus(tag: string, status: 2 | 1): Promise<number> {
    string({ tag }, 'tag', undefined, 128);
    return (await this.database.query("UPDATE channels SET status=$2 WHERE payload->>'tag'=$1", [tag, status])).rowCount ?? 0;
  }

  /**
   * 原子编辑同标签渠道的模型/分组/优先级/权重/映射或标签名，沿用前端TagOperationParams。
   * @param input tag及可选new_tag、priority、weight、models、groups、model_mapping。
   * @returns 实际更新数量；无匹配标签时为0。
   * @throws 不支持字段501，配置非法400，所有修改在任一步失败时回滚。
   */
  async editTag(input: Input): Promise<number> {
    const tag = string(input, 'tag', undefined, 128);
    const allowed = new Set(['tag', 'new_tag', 'priority', 'weight', 'models', 'groups', 'model_mapping']);
    for (const [field, value] of Object.entries(input)) if (!allowed.has(field) && channelConfigured(value)) unsupported(`Tag option ${field} is not supported`);
    // updates 只携带管理员实际提交的可编辑字段；groups是Go批量接口中的字段名。
    const updates: Input = {};
    for (const field of ['priority', 'weight', 'models', 'model_mapping']) if (input[field] !== undefined) updates[field] = input[field];
    if (input.new_tag !== undefined) updates.tag = string(input, 'new_tag', '', 128);
    if (input.groups !== undefined) updates.group = input.groups;
    return this.database.transaction(async client => {
      const records = await client.query("SELECT * FROM channels WHERE payload->>'tag'=$1 ORDER BY id FOR UPDATE", [tag]);
      for (const row of records.rows) {
        const channel = parseChannelInput({ ...editableChannel(row), ...updates }, this.secrets, String(row.key_ciphertext), Number(row.status) === 3);
        await client.query('UPDATE channels SET priority=$2,models=$3,group_names=$4,payload=$5::jsonb WHERE id=$1', [row.id, channel.priority, channel.models, channel.group_names, JSON.stringify({ ...object(row.payload), ...channel.payload })]);
      }
      return records.rows.length;
    });
  }

  /**
   * 验证直接从channels派生的路由配置；本实现没有可失同步的abilities副本。
   * @returns success为有效渠道数，fails为缺少模型/分组的真实异常记录数。
   */
  async verifyRouting() {
    const row = (await this.database.query('SELECT count(*) FILTER(WHERE cardinality(models)>0 AND cardinality(group_names)>0)::int AS success,count(*) FILTER(WHERE cardinality(models)=0 OR cardinality(group_names)=0)::int AS fails FROM channels')).rows[0];
    return { success: Number(row.success), fails: Number(row.fails) };
  }
}
