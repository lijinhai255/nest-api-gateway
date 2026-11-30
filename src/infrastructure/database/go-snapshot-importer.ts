import { createHash } from 'node:crypto';
import { DatabaseService } from './database.service.js';
import type { SqlTransaction } from './database.types.js';
import { keyHash, SecretsService } from '../../common/secrets.service.js';
import {GoAuditHydrator} from './go-audit-hydrator.js';
import {parseGoSnapshotJSON} from './go-snapshot-json.js';
import {CHANNEL_SOURCE_FIELDS,captureChannelSourcePatch,decodeChannelSourceForm,encodeChannelSourceForm,fingerprintChannelSourceField,projectChannelSource,type ChannelSourceProjection} from '../../common/channel-source-form.js';

/** GoSnapshot 只能来自受保护的只读导出文件，不提供 HTTP 上传/导入入口。 */
export type GoSnapshot = Record<string, Record<string, unknown>[]>;
/** Comparison 只报告表/字段名，不能包含来源凭证或口令派生值。 */
export interface Comparison { /** 全部比较通过时为true。 */ ok: boolean; /** 脱敏差异定位。 */ differences: string[] }
/** InsertTable 只允许编译期已知的迁移目标，源文件不能控制SQL标识符。 */
type InsertTable = 'users' | 'channels' | 'api_keys' | 'usage_logs' | 'go_quota_data' | 'go_perf_metrics' | 'models' | 'vendors' | 'prefill_groups' | 'task_history' | 'redemptions' | 'top_ups';

/**
 * 读取来源安全整数，拒绝JSON精度丢失，不做四舍五入或静默钳位。
 * @param row 来源数据库行。
 * @param key 业务数字字段。
 * @param fallback 来源缺省值，未给时为0。
 * @returns 可精确表示的整数。
 * @throws 来源不是安全整数时阻止整批导入。
 */
function number(row: Record<string, unknown>, key: string, fallback = 0): number {
  // value 为来源数字；null仅按明确的Go缺省处理。
  const value = row[key] ?? fallback;
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new Error(`Unsafe source integer: ${key}`);
  return value;
}

/**
 * 保留来源文本，null采用Go文本字段的空值语义。
 * @param row 来源行。
 * @param key 文本字段。
 * @param fallback 缺省文本。
 * @returns 未改写的文本。
 */
function text(row: Record<string, unknown>, key: string, fallback = ''): string {
  // value 不接受对象的隐式[object Object]转换。
  const value = row[key] ?? fallback;
  if (typeof value !== 'string') throw new Error(`Invalid source text: ${key}`);
  return value;
}

/**
 * 解析渠道JSON对象；空文本代表未配置，格式错误必须显式失败。
 * @param value Go JSON文本或已经导出的JSON对象。
 * @returns 配置对象，未配置时为空对象。
 */
function jsonObject(value: unknown): Record<string, unknown> {
  if (value === undefined || value === null || value === '') return {};
  // parsed 保留JSON标量类型，不把数组/布尔当作配置对象。
  const parsed = typeof value === 'string' ? JSON.parse(value) as unknown : value;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid source JSON object');
  return parsed as Record<string, unknown>;
}

/**
 * 将Go逗号分隔目录转换为有序且去重的数组。
 * @param value 模型或组CSV。
 * @param fallback 空组的Go默认值；模型不传。
 * @returns 数组，空模型仍为空数组。
 */
function csv(value: string, fallback?: string): string[] {
  // items 保留第一次出现的目录顺序。
  const items = [...new Set(value.split(',').map((part) => part.trim()).filter(Boolean))];
  return items.length ? items : fallback ? [fallback] : [];
}

/**
 * 将Go Unix秒映射为数据库时间，不借导入时刻覆盖历史。
 * @param seconds 原始Unix秒。
 * @returns ISO时间文本。
 */
function timestamp(seconds: number): string {
  // date 对超出JS时间范围的来源值也明确拒绝。
  const date = new Date(seconds * 1000);
  if (!Number.isFinite(date.getTime())) throw new Error('Invalid source timestamp');
  return date.toISOString();
}

/**
 * 将来源float64序列化值和PG NUMERIC转为无指数、无冗余零的十进制文本，比较时不再转回浮点数。
 * @param value 已验证非负有限的来源money，或PG返回的精确NUMERIC文本。
 * @returns 金额的规范十进制；9.9900与9.99等价，更低有效位差异仍可检测。
 * @throws 损坏数值文本或异常指数拒绝比较，调用方只返回脱敏字段差异。
 */
function canonicalMoney(value: unknown): string {
  // matched保留十进制整数、小数与可选指数，既不接受NaN/Infinity也不接受隐式对象转换。
  const matched = typeof value === 'number' || typeof value === 'string' ? /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/iu.exec(String(value)) : null;
  if (!matched) throw new Error('Invalid money representation');
  // fraction/digits/scale分别为原小数、完整数字和十进制移动位数，来源float64指数绝对值至多324。
  const fraction = matched[2] ?? '', digits = matched[1] + fraction, scale = fraction.length - Number(matched[3] ?? 0);
  if (!Number.isSafeInteger(scale) || Math.abs(Number(matched[3] ?? 0)) > 1000) throw new Error('Invalid money exponent');
  // plain展开指数后只删除无意义前导/末尾零；不会四舍五入任何有效数字。
  let plain = scale <= 0 ? digits + '0'.repeat(-scale) : scale >= digits.length ? `0.${'0'.repeat(scale - digits.length)}${digits}` : `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
  plain = plain.replace(/^0+(?=\d)/u, '');
  if (plain.includes('.')) plain = plain.replace(/0+$/u, '').replace(/\.$/u, '');
  return plain;
}

/** 原子导入Go快照：只写空目标库，历史日志不产生新预留、扣款或有效旧会话。 */
export class GoSnapshotImporter {
  /**
   * 注入Nest专用连接池和部署加密密钥，不连接Go生产库。
   * @param database 明确选择的独立目标数据库。
   * @param secrets 渠道、API Key和来源私有快照的AES-GCM加密服务。
   */
  constructor(private readonly database: DatabaseService, private readonly secrets: SecretsService) {}

  /**
   * 校验完整来源结构及MFA条件，防止数据精度损坏或认证降级。
   * @param source 受保护文件解析后的完整Go数据库对象。
   * @returns 校验后的来源对象。
   * @throws 表缺失、类型非法、启用MFA但尚未迁移其验证器时拒绝导入。
   */
  private validate(source: unknown): GoSnapshot {
    if (!source || typeof source !== 'object' || Array.isArray(source)) throw new Error('Invalid Go snapshot');
    // snapshot/tables 只检查数据结构，不接收额外SQL或脚本。
    const snapshot = source as GoSnapshot;
    for (const table of ['users', 'channels', 'tokens', 'logs', 'options', 'quota_data', 'perf_metrics', 'two_fas', 'passkey_credentials']) if (!Array.isArray(snapshot[table])) throw new Error(`Missing source table: ${table}`);
    for (const [table, rows] of Object.entries(snapshot)) {
      if (!Array.isArray(rows) || rows.some((row) => !row || typeof row !== 'object' || Array.isArray(row))) throw new Error(`Invalid source rows: ${table}`);
    }
    if (snapshot.two_fas.length || snapshot.passkey_credentials.length) throw new Error('Source MFA requires a migrated verifier before import');
    if (!snapshot.users.length) throw new Error('Source users must not be empty');
    return snapshot;
  }

  /**
   * 使用固定目标表/内部构造字段进行参数化插入。
   * @param client 当前独占导入事务。
   * @param table 编译期限定的目标表。
   * @param row 由映射函数构造的列值，不能直接展开来源对象。
   * @returns 插入成功后完成。
   */
  private async insert(client: SqlTransaction, table: InsertTable, row: Record<string, unknown>): Promise<void> {
    // fields 仅来自本文件的显式映射对象，所有来源值通过$N绑定。
    const fields = Object.keys(row);
    await client.query(`INSERT INTO ${table}(${fields.map((field) => `"${field}"`).join(',')}) VALUES(${fields.map((_, index) => `$${index + 1}`).join(',')})`, Object.values(row));
  }

  /**
   * 在空独立库中导入来源并完成同事务核对，任一步失败则整批回滚。
   * @param input 只读快照的解析内容。
   * @returns 来源指纹、逐表行数及金额核对；不返回凭证或来源私有内容。
   * @throws 目标非空、来源约束冲突或核对失败时拒绝写入。
   */
  async import(input: unknown) {
    // source/fingerprint/counts 用来建立可追踪的来源批次，指纹不包含明文输出。
    const source = this.validate(input);
    const fingerprint = createHash('sha256').update(JSON.stringify(source)).digest('hex');
    const counts = Object.fromEntries(Object.entries(source).map(([table, rows]) => [table, rows.length]));
    return this.database.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(739201002)');
      await client.query('LOCK TABLE users,channels,api_keys,usage_logs,gateway_settings,redemptions,top_ups,wallet_transactions,audit_logs IN EXCLUSIVE MODE');
      for (const table of ['users', 'channels', 'api_keys', 'usage_logs', 'billing_ledger', 'auth_sessions', 'gateway_settings', 'go_source_rows', 'go_imports', 'go_quota_data', 'go_perf_metrics', 'models', 'vendors', 'prefill_groups', 'task_history', 'redemptions', 'top_ups', 'wallet_transactions', 'audit_logs', 'go_audit_import_receipts']) {
        if (Number((await client.query(`SELECT count(*) AS count FROM ${table}`)).rows[0].count)) throw new Error('Go import requires an empty target database');
      }
      for (const row of source.users) await this.insert(client, 'users', this.userRow(row));
      for (const row of source.channels) {
        // 新完整导入在同Tx保存原SQL字符串；不把canonical JSON冒充来源原文。
        const mapped=this.channelRow(row);await this.insert(client,'channels',mapped);
        const ciphertext=this.channelSourceCipher(row,mapped),updated=await client.query('UPDATE channels SET go_form_ciphertext=$2 WHERE id=$1 RETURNING go_form_ciphertext',[mapped.id,ciphertext]);
        const actual=(await client.query('SELECT * FROM channels WHERE id=$1',[mapped.id])).rows[0];
        if(updated.rowCount!==1||updated.rows.length!==1||updated.rows[0].go_form_ciphertext!==ciphertext||!actual||actual.go_form_ciphertext!==ciphertext||Number(actual.type)!==mapped.type||Number(actual.created_time)!==mapped.created_time||CHANNEL_SOURCE_FIELDS.some(field=>fingerprintChannelSourceField(field,this.channelProjection(actual))!==fingerprintChannelSourceField(field,this.channelProjection(mapped))))throw new Error('Go channel source metadata was not applied');
        decodeChannelSourceForm(ciphertext,{channelId:Number(mapped.id),createdTime:Number(mapped.created_time)},this.channelProjection(actual),this.secrets);
      }
      for (const row of source.tokens) await this.insert(client, 'api_keys', this.keyRow(row));
      for (const row of source.logs) await this.insert(client, 'usage_logs', this.logRow(row));
      for (const row of source.vendors ?? []) await this.insert(client, 'vendors', this.catalogRow('vendors', row));
      for (const row of source.models ?? []) await this.insert(client, 'models', this.catalogRow('models', row));
      for (const row of source.prefill_groups ?? []) await this.insert(client, 'prefill_groups', this.catalogRow('prefill_groups', row));
      for (const row of source.tasks ?? []) await this.insert(client, 'task_history', this.taskRow(row));
      // 两类钱包历史仅复制既有状态；不调用Billing或从成功订单/已用兑换码再次增加余额。
      for (const row of source.redemptions ?? []) await this.insert(client, 'redemptions', this.redemptionRow(row));
      for (const row of source.top_ups ?? []) await this.insert(client, 'top_ups', this.topUpRow(row));
      for (const row of source.options) await client.query('INSERT INTO gateway_settings(key,value) VALUES($1,$2::jsonb)', [`go.option.${text(row, 'key')}`, JSON.stringify({ ciphertext: this.secrets.encrypt(text(row, 'value')) })]);
      for (const row of source.quota_data) await this.insert(client, 'go_quota_data', this.quotaRow(row));
      for (const row of source.perf_metrics) await this.insert(client, 'go_perf_metrics', this.performanceRow(row));
      for (const [table, rows] of Object.entries(source)) for (let ordinal = 0; ordinal < rows.length; ordinal++) await client.query('INSERT INTO go_source_rows(source_table,ordinal,row_ciphertext) VALUES($1,$2,$3)', [table, ordinal, this.secrets.encrypt(JSON.stringify(rows[ordinal]))]);
      for (const table of ['users', 'channels', 'api_keys', 'usage_logs', 'models', 'vendors', 'prefill_groups', 'task_history', 'redemptions', 'top_ups']) await client.query(`SELECT setval(pg_get_serial_sequence('${table}','id'),COALESCE((SELECT max(id) FROM ${table}),1),(SELECT count(*)>0 FROM ${table}))`);
      // comparison 在同一事务连接上读取刚导入的结果，不会漏掉未提交行。
      const comparison = await this.compare(client, source);
      if (!comparison.ok) throw new Error(`Go import verification failed: ${comparison.differences.join('; ')}`);
      await client.query('INSERT INTO go_imports(fingerprint,source_counts) VALUES($1,$2::jsonb)', [fingerprint, JSON.stringify(counts)]);
      // 新完整来源含audit时在同Tx激活；旧复制库仅用受控hydrate，不能再次走完整import。
      if(source.audit_logs)await new GoAuditHydrator(this.database,this.secrets).hydrateInImport(client,source);
      return { fingerprint, counts, comparison };
    });
  }

  /**
   * 映射Go用户，密码只复制派生值，所有有效会话由Nest新登录创建。
   * @param source Go users行。
   * @returns 完整目标用户字段，不执行数据库副作用。
   */
  private userRow(source: Record<string, unknown>): Record<string, unknown> {
    // row 逐个定义字段，来源access_token等秘密仅进入加密存档。
    const row: Record<string, unknown> = { id: number(source, 'id'), username: text(source, 'username'), display_name: text(source, 'display_name'), password_hash: text(source, 'password'), role: number(source, 'role', 1), status: number(source, 'status', 1), group_name: text(source, 'group', 'default'), created_at: timestamp(number(source, 'created_at')), updated_at: timestamp(number(source, 'created_at')), deleted_at: source.deleted_at ?? null, auth_version: number(source, 'auth_version', 1), aff_history_quota: number(source, 'aff_history') };
    for (const key of ['quota', 'used_quota', 'request_count', 'last_login_at', 'aff_count', 'aff_quota', 'inviter_id']) row[key] = number(source, key);
    for (const key of ['email', 'remark', 'setting', 'github_id', 'discord_id', 'oidc_id', 'wechat_id', 'telegram_id', 'linux_do_id', 'stripe_customer', 'aff_code']) row[key] = text(source, key);
    return row;
  }

  /**
   * 保留原厂商类型、分组和配置，渠道key只写入密文列。
   * @param source Go channels行。
   * @returns 完整目标渠道字段，密钥重新加密。
   */
  private channelRow(source: Record<string, unknown>): Record<string, unknown> {
    // payload 是适配器约定的非key元数据；不展开来源未知字段。
    const payload: Record<string, unknown> = {};
    for (const key of ['model_mapping', 'status_code_mapping', 'setting', 'settings', 'param_override', 'header_override', 'channel_info']) payload[key] = jsonObject(source[key]);
    for (const key of ['test_model', 'tag', 'remark', 'other', 'other_info']) payload[key] = text(source, key);
    payload.openai_organization = text(source, 'open_ai_organization');
    for (const key of ['auto_ban', 'weight', 'used_quota']) payload[key] = number(source, key);
    // balance 是显示用来源值，原始精度同时保留在加密存档。
    payload.balance = source.balance ?? 0;
    const row: Record<string, unknown> = { id: number(source, 'id'), type: number(source, 'type'), name: text(source, 'name'), status: number(source, 'status', 1), key_ciphertext: this.secrets.encrypt(text(source, 'key')), base_url: text(source, 'base_url'), models: csv(text(source, 'models')), group_names: csv(text(source, 'group'), 'default'), priority: source.priority === null ? null : number(source, 'priority'), payload };
    for (const key of ['created_time', 'test_time', 'response_time', 'balance_updated_time']) row[key] = number(source, key);
    return row;
  }

  /** @param source 原Go SQL行，不是HTTP表单。 @param mapped 映射后真实运行配置。 @returns 绑定渠道身份的私有原文；来源缺少的字段保持unknown。 */
  private channelSourceCipher(source:Record<string,unknown>,mapped:Record<string,unknown>):string|null{
    // raw显式处理Go数据库列别名；unknown字段不从canonical默认值反推。
    const raw:Record<string,unknown>={};
    for(const field of CHANNEL_SOURCE_FIELDS){const sourceKey=field==='openai_organization'?'open_ai_organization':field;if(Object.hasOwn(source,sourceKey))raw[field]=source[sourceKey];}
    return encodeChannelSourceForm({channelId:Number(mapped.id),createdTime:Number(mapped.created_time)},this.channelProjection(mapped),captureChannelSourcePatch(raw),this.secrets);
  }

  /** @param row 真SQL行或私有source映射。 @returns 只投影七配置，不含key/其它元数据。 */
  private channelProjection(row:Record<string,unknown>):ChannelSourceProjection{
    return projectChannelSource({base_url:String(row.base_url),payload:row.payload as Record<string,unknown>});
  }

  /**
   * 为早期独立复制库补齐原渠道字符串知识；只认证原快照与加密归档，绝不重新导入配置/财务。
   * @param input 与go_imports完全相同的受保护完整快照，不能仅传channels。
   * @returns 实际补入/已有/快照后已变更而跳过的数量；不输出私有原文或ID。
   * @throws 来源/密文不符或已知元数据损坏时整Tx回滚；已有可信基线永不覆盖。
   */
  async hydrateChannelForms(input:unknown){
    // source在首次await前克隆，等待锁时原调用者不能改来源/指纹。
    const source=this.validate(parseGoSnapshotJSON(JSON.stringify(input))),fingerprint=createHash('sha256').update(JSON.stringify(source)).digest('hex');
    return this.database.transaction(async client=>{
      await client.query('SELECT pg_advisory_xact_lock(739201002)');
      const imports=(await client.query('SELECT fingerprint,source_counts FROM go_imports')).rows;
      if(imports.length!==1||imports[0].fingerprint!==fingerprint||(imports[0].source_counts as Record<string,unknown>).channels!==source.channels.length)throw new Error('Go channel source verification failed');
      const archive=(await client.query("SELECT ordinal,row_ciphertext FROM go_source_rows WHERE source_table='channels' ORDER BY ordinal")).rows;
      if(archive.length!==source.channels.length)throw new Error('Go channel source verification failed');
      for(let ordinal=0;ordinal<archive.length;ordinal++){
        const ciphertext=archive[ordinal].row_ciphertext;
        if(archive[ordinal].ordinal!==ordinal||typeof ciphertext!=='string'||!/^v1:[a-f0-9]{24}:[a-f0-9]{32}:(?:[a-f0-9]{2})+$/u.test(ciphertext)||this.secrets.decrypt(ciphertext)!==JSON.stringify(source.channels[ordinal]))throw new Error('Go channel source verification failed');
      }
      // 按稳定主键顺序取实体锁，与HTTP批量操作避免逆序；不取设置/用户/凭证锁。
      let hydrated=0,existing=0,skipped=0;
      for(const original of [...source.channels].sort((left,right)=>number(left,'id')-number(right,'id'))){
        const row=(await client.query('SELECT * FROM channels WHERE id=$1 FOR UPDATE',[number(original,'id')])).rows[0],expected=this.channelRow(original);
        if(!row||Number(row.type)!==expected.type||Number(row.created_time)!==expected.created_time){skipped++;continue;}
        const actualProjection=this.channelProjection(row),expectedProjection=this.channelProjection(expected),identity={channelId:Number(row.id),createdTime:Number(row.created_time)};
        if(row.go_form_ciphertext!==null){decodeChannelSourceForm(String(row.go_form_ciphertext),identity,actualProjection,this.secrets);existing++;continue;}
        if(CHANNEL_SOURCE_FIELDS.some(field=>fingerprintChannelSourceField(field,actualProjection)!==fingerprintChannelSourceField(field,expectedProjection))){skipped++;continue;}
        const ciphertext=this.channelSourceCipher(original,row);
        if(ciphertext===null){skipped++;continue;}
        const updated=await client.query('UPDATE channels SET go_form_ciphertext=$2 WHERE id=$1 AND go_form_ciphertext IS NULL RETURNING go_form_ciphertext',[row.id,ciphertext]);
        const actual=(await client.query('SELECT go_form_ciphertext,base_url,payload,type,created_time FROM channels WHERE id=$1',[row.id])).rows[0];
        if(updated.rowCount!==1||updated.rows.length!==1||updated.rows[0].go_form_ciphertext!==ciphertext||!actual||actual.go_form_ciphertext!==ciphertext||Number(actual.type)!==expected.type||Number(actual.created_time)!==expected.created_time||CHANNEL_SOURCE_FIELDS.some(field=>fingerprintChannelSourceField(field,this.channelProjection(actual))!==fingerprintChannelSourceField(field,expectedProjection)))throw new Error('Go channel source metadata was not applied');
        decodeChannelSourceForm(ciphertext,identity,this.channelProjection(actual),this.secrets);hydrated++;
      }
      return{ok:true,hydrated,existing,skipped};
    });
  }

  /**
   * 转换Go API令牌为Nest摘要与密文；不更换令牌本身。
   * @param source Go tokens行。
   * @returns 令牌目标字段，凭证明文不进入普通元数据。
   */
  private keyRow(source: Record<string, unknown>): Record<string, unknown> {
    // bare 是原Go固定长度Key；不能将损坏来源修剪为另一把有效Key。
    const bare = text(source, 'key');
    if (!/^(?:[A-Za-z0-9_-]{43}|[A-Za-z0-9]{48})$/u.test(bare)) throw new Error('Invalid source token format');
    const row: Record<string, unknown> = { id: number(source, 'id'), user_id: number(source, 'user_id'), name: text(source, 'name'), key_hash: keyHash(`sk-${bare}`), key_ciphertext: this.secrets.encrypt(bare), group_name: text(source, 'group', 'default'), deleted_at: source.deleted_at ?? null };
    for (const key of ['status', 'remain_quota', 'used_quota', 'expired_time', 'created_time', 'accessed_time']) row[key] = number(source, key, key === 'expired_time' ? -1 : key === 'status' ? 1 : 0);
    for (const key of ['unlimited_quota', 'model_limits_enabled', 'cross_group_retry', 'allow_user_quota_query']) {
      if (source[key] !== undefined && source[key] !== null && typeof source[key] !== 'boolean') throw new Error(`Invalid source boolean: ${key}`);
      row[key] = source[key] ?? false;
    }
    for (const key of ['model_limits', 'allow_ips', 'default_model', 'auto_groups']) row[key] = text(source, key);
    return row;
  }

  /**
   * 导入历史日志，保留来源显示快照及非UUID请求编号，绝不创建预留。
   * @param source Go logs行。
   * @returns 历史日志目标字段，不创建预留或扣费。
   */
  private logRow(source: Record<string, unknown>): Record<string, unknown> {
    // row 中request_id=NULL仅对is_historical=true合法，原编号独立保存。
    const row: Record<string, unknown> = { id: number(source, 'id'), request_id: null, is_historical: true, source_request_id: text(source, 'request_id'), upstream_request_id: text(source, 'upstream_request_id'), source_username: text(source, 'username'), source_token_name: text(source, 'token_name'), source_channel_name: text(source, 'channel_name'), user_id: number(source, 'user_id'), token_id: number(source, 'token_id'), channel: number(source, 'channel_id'), group_name: text(source, 'group', 'default'), model_name: text(source, 'model_name'), content: text(source, 'content'), other: text(source, 'other'), ip: text(source, 'ip'), is_stream: source.is_stream ?? false, use_time: source.use_time ?? 0 };
    if (typeof row.use_time !== 'number' || !Number.isFinite(row.use_time)) throw new Error('Invalid source latency');
    for (const key of ['type', 'quota', 'prompt_tokens', 'completion_tokens', 'created_at']) row[key] = number(source, key);
    return row;
  }

  /**
   * 导入模型、厂商与预填元数据，保留软删除与原ID，不触发官方同步。
   * @param table 固定元数据表。
   * @param source 来源行。
   * @returns 目录目标字段，JSON列用绑定文本保存。
   */
  private catalogRow(table: 'models' | 'vendors' | 'prefill_groups', source: Record<string, unknown>): Record<string, unknown> {
    // row 的字段按各表显式列举；JSON字段由源格式解析，不改变内容语义。
    const row: Record<string, unknown> = { id: number(source, 'id'), created_time: number(source, 'created_time'), updated_time: number(source, 'updated_time'), deleted_at: source.deleted_at ?? null, description: text(source, 'description') };
    if (table === 'prefill_groups') {
      row.name = text(source, 'name'); row.type = text(source, 'type');
      row.items = source.items === null || source.items === undefined || source.items === '' ? null : JSON.stringify(typeof source.items === 'string' ? JSON.parse(source.items) as unknown : source.items);
    } else {
      row.icon = text(source, 'icon'); row.status = number(source, 'status', 1);
      if (table === 'vendors') row.name = text(source, 'name');
      else {
        for (const key of ['model_name', 'tags', 'endpoints']) row[key] = text(source, key);
        for (const key of ['vendor_id', 'name_rule', 'sync_official']) row[key] = number(source, key);
        // capabilities 原Go是JSON文本，PG列是JSONB，绑定JSON文本防止被当PG数组。
        row.capabilities = source.capabilities === null || source.capabilities === undefined || source.capabilities === '' ? null : JSON.stringify(typeof source.capabilities === 'string' ? JSON.parse(source.capabilities) as unknown : source.capabilities);
      }
    }
    return row;
  }

  /** @param source 原Go小时聚合。 @returns 保留全部原始计数和维度的目标行。 */
  private quotaRow(source: Record<string, unknown>): Record<string, unknown> {
    const row: Record<string, unknown> = {};
    for (const key of ['id', 'user_id', 'token_id', 'channel_id', 'created_at', 'token_used', 'count', 'quota', 'cache_read_tokens', 'cache_creation_tokens']) row[key] = number(source, key);
    for (const key of ['username', 'node_name', 'model_name', 'use_group']) row[key] = text(source, key, key === 'use_group' ? 'default' : '');
    return row;
  }

  /** @param source 原Go已观测性能桶。 @returns 完整性能计数目标行，不推测未知量。 */
  private performanceRow(source: Record<string, unknown>): Record<string, unknown> {
    const row: Record<string, unknown> = { group_name: text(source, 'group', 'default'), model_name: text(source, 'model_name') };
    for (const key of ['id', 'bucket_ts', 'ttft_count', 'ttft_sum_ms', 'generation_ms', 'output_tokens', 'request_count', 'success_count', 'total_latency_ms']) row[key] = number(source, key);
    return row;
  }

  /**
   * 转换原Go任务历史；私密状态重新加密，任何历史状态都不创建可执行job。
   * @param source Go tasks行，JSONB保持原对象/标量结构。
   * @returns 任务展示表目标字段，is_historical固定true。
   */
  private taskRow(source: Record<string, unknown>): Record<string, unknown> {
    // row显式白名单映射，不将来源private_data复制到普通JSONB。
    const row: Record<string, unknown> = { group_name: text(source, 'group', 'default'), is_historical: true };
    for (const key of ['id', 'created_at', 'updated_at', 'user_id', 'channel_id', 'quota', 'submit_time', 'start_time', 'finish_time']) row[key] = number(source, key);
    for (const key of ['task_id', 'platform', 'action', 'status', 'fail_reason', 'progress']) row[key] = text(source, key);
    for (const key of ['properties', 'data']) row[key] = source[key] === undefined || source[key] === null ? null : JSON.stringify(source[key]);
    row.private_data_ciphertext = source.private_data === undefined || source.private_data === null ? null : this.secrets.encrypt(JSON.stringify(source.private_data));
    return row;
  }

  /**
   * 保留Go兑换凭证及使用/软删除历史，原始key只进入摘要与密文。
   * @param source Go redemptions行，Count是请求临时字段，不导入。
   * @returns 显式目标字段；历史轮次固定0，不产生钱包交易或充值日志。
   * @throws 非法整数/文本由当前导入事务回滚，不能修剪或替换来源key。
   */
  private redemptionRow(source: Record<string, unknown>): Record<string, unknown> {
    // code保留来源原字符，hash供未来合法enabled码查询，ciphertext仅管理员授权读取。
    const code = text(source, 'key');
    if (!code || code.length > 256) throw new Error('Invalid source redemption key');
    // row只列Go持久字段；历史发行人/使用人0或已删除ID不强制伪造有效账号。
    const row: Record<string, unknown> = { name: text(source, 'name'), key_hash: keyHash(code), key_ciphertext: this.secrets.encrypt(code), deleted_at: source.deleted_at ?? null, use_generation: 0 };
    for (const key of ['id', 'user_id', 'quota', 'created_time', 'redeemed_time', 'used_user_id', 'expired_time']) row[key] = number(source, key);
    row.status = number(source, 'status', 1);
    return row;
  }

  /**
   * 保留Go充值订单原始金额和终态，不重放支付/充值副作用。
   * @param source Go top_ups行，money按源float64序列化值保留，amount仍为安全整数。
   * @returns is_historical=true的原订单，旧版本缺省provider保持空字符串。
   * @throws 非有限/负数money、非法字段或DB约束失败导致整批回滚。
   */
  private topUpRow(source: Record<string, unknown>): Record<string, unknown> {
    // money来自原版实付float64，不是钱包quota；允许小数但不允许非数/无穷或负数。
    const money = source.money ?? 0;
    if (typeof money !== 'number' || !Number.isFinite(money) || money < 0) throw new Error('Invalid source top-up money');
    // row显式保留订单快照，历史owner允许0，不根据success状态发放任何信用额。
    const row: Record<string, unknown> = { money, is_historical: true };
    for (const key of ['id', 'user_id', 'amount', 'create_time', 'complete_time']) row[key] = number(source, key);
    for (const key of ['trade_no', 'payment_method', 'payment_provider', 'status']) row[key] = text(source, key);
    return row;
  }

  /**
   * 比较导入后的核心字段、ID集合、凭证和聚合金额，只返回差异字段。
   * @param client 同一事务或已初始化数据库的查询入口。
   * @param source 完整来源快照。
   * @returns 不含秘密值的比较结果。
   */
  private async compare(client: Pick<SqlTransaction, 'query'>, source: GoSnapshot): Promise<Comparison> {
    // differences 仅包含表名、ID与列名，绝不记录原始值或密钥。
    const differences: string[] = [];
    /** 按对象键排序比较JSON，数组顺序和标量类型仍严格保留。 */
    const canonical = (value: unknown): string => JSON.stringify(value, (_key, item: unknown) => item && typeof item === 'object' && !Array.isArray(item) && !(item instanceof Date) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
    // mappings固定表和映射器，比较所有明确转换的字段而非只比较行数或金额。
    const mappings: [string, InsertTable, (row: Record<string, unknown>) => Record<string, unknown>][] = [
      ['users', 'users', (row) => this.userRow(row)], ['channels', 'channels', (row) => this.channelRow(row)],
      ['tokens', 'api_keys', (row) => this.keyRow(row)], ['logs', 'usage_logs', (row) => this.logRow(row)],
      ['quota_data', 'go_quota_data', (row) => this.quotaRow(row)], ['perf_metrics', 'go_perf_metrics', (row) => this.performanceRow(row)],
      ['models', 'models', (row) => this.catalogRow('models', row)], ['vendors', 'vendors', (row) => this.catalogRow('vendors', row)], ['prefill_groups', 'prefill_groups', (row) => this.catalogRow('prefill_groups', row)],
      ['tasks', 'task_history', (row) => this.taskRow(row)],
      ['redemptions', 'redemptions', (row) => this.redemptionRow(row)], ['top_ups', 'top_ups', (row) => this.topUpRow(row)],
    ];
    for (const [sourceTable, table, mapper] of mappings) {
      // records 按业务ID关联，缺失和多余ID都算不一致。
      const records = (await client.query(`SELECT * FROM ${table}`)).rows;
      const indexed = new Map(records.map((row) => [Number(row.id), row]));
      if (records.length !== (source[sourceTable]?.length ?? 0)) differences.push(`${sourceTable}.count`);
      for (const original of source[sourceTable] ?? []) {
        const expected = mapper(original);
        const actual = indexed.get(number(original, 'id'));
        if (!actual) { differences.push(`${sourceTable}.id:${number(original, 'id')}`); continue; }
        for (const [column, wanted] of Object.entries(expected)) {
          // encrypted使用新随机nonce，必须解密后比较而不是比较密文字符串。
          let equal: boolean;
          try {
            if (column === 'key_ciphertext') equal = this.secrets.decrypt(String(actual[column])) === original.key;
            else if (column === 'private_data_ciphertext') equal = wanted === null ? actual[column] === null : canonical(JSON.parse(this.secrets.decrypt(String(actual[column])))) === canonical(original.private_data);
            else if (actual[column] instanceof Date) equal = typeof wanted === 'string' && (actual[column] as Date).toISOString() === new Date(wanted).toISOString();
            else if (table === 'top_ups' && column === 'money') equal = canonicalMoney(actual[column]) === canonicalMoney(wanted);
            else if (typeof wanted === 'number') equal = actual[column] !== null && ['string', 'number', 'bigint'].includes(typeof actual[column]) && Number(actual[column]) === wanted;
            else if (['capabilities', 'items', 'properties', 'data'].includes(column)) equal = canonical(actual[column]) === canonical(typeof wanted === 'string' ? JSON.parse(wanted) as unknown : wanted);
            else equal = canonical(actual[column]) === canonical(wanted);
          } catch { equal = false; }
          if (!equal) differences.push(`${sourceTable}.${column}:${number(original, 'id')}`);
        }
      }
    }
    // 设置与存档不仅核对行数，还逐个解密检查内容；旧会话存档不能成为有效登录会话。
    const options = (await client.query("SELECT key,value FROM gateway_settings WHERE key LIKE 'go.option.%'")).rows;
    if (options.length !== source.options.length) differences.push('options.count');
    for (const row of source.options) {
      const saved = options.find((option) => option.key === `go.option.${text(row, 'key')}`);
      try { if (!saved || this.secrets.decrypt(String((saved.value as { ciphertext: unknown }).ciphertext)) !== text(row, 'value')) differences.push(`options.value:${text(row, 'key')}`); }
      catch { differences.push(`options.ciphertext:${text(row, 'key')}`); }
    }
    const archived = (await client.query('SELECT source_table,ordinal,row_ciphertext FROM go_source_rows ORDER BY source_table,ordinal')).rows;
    if (archived.length !== Object.values(source).reduce((sum, rows) => sum + rows.length, 0)) differences.push('archive.count');
    const archiveIndex = new Map(archived.map((row) => [`${String(row.source_table)}:${Number(row.ordinal)}`, row.row_ciphertext]));
    for (const [table, rows] of Object.entries(source)) for (let ordinal = 0; ordinal < rows.length; ordinal++) {
      try { const raw = archiveIndex.get(`${table}:${ordinal}`); if (typeof raw !== 'string' || canonical(JSON.parse(this.secrets.decrypt(raw))) !== canonical(rows[ordinal])) differences.push(`archive.${table}:${ordinal}`); }
      catch { differences.push(`archive.${table}:${ordinal}`); }
    }
    return { ok: differences.length === 0, differences };
  }

  /**
   * 导入后只读复核；不修复、不覆盖目标字段。
   * @param input 原只读快照，不能只传部分表来掩盖缺失。
   * @returns 脱敏比较结果。
   */
  async verify(input: unknown): Promise<Comparison> { return this.compare(this.database, this.validate(input)); }

  /**
   * 为早期已复制且尚未有新任务的对照库补齐017任务展示表，不重新执行整体导入。
   * @param input 必须与go_imports指纹完全相同的原始快照。
   * @returns 实际补入数量；源核心表、额度和原始存档均保持不动。
   * @throws 指纹不符、目标任务表非空或补入后核对不一致时整批回滚。
   */
  async hydrateTasks(input: unknown) {
    const source = this.validate(input);
    const fingerprint = createHash('sha256').update(JSON.stringify(source)).digest('hex');
    return this.database.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(739201002)');
      await client.query('LOCK TABLE task_history IN EXCLUSIVE MODE');
      if (!(await client.query('SELECT 1 FROM go_imports WHERE fingerprint=$1', [fingerprint])).rowCount) throw new Error('Go import fingerprint does not match');
      if (Number((await client.query('SELECT count(*) AS count FROM task_history')).rows[0].count)) throw new Error('Historical task hydration requires an empty target table');
      for (const row of source.tasks ?? []) await this.insert(client, 'task_history', this.taskRow(row));
      await client.query("SELECT setval(pg_get_serial_sequence('task_history','id'),COALESCE((SELECT max(id) FROM task_history),1),(SELECT count(*)>0 FROM task_history))");
      const comparison = await this.compare(client, source);
      if (!comparison.ok) throw new Error('Historical task hydration verification failed');
      return { imported: source.tasks?.length ?? 0, comparison };
    });
  }
}
