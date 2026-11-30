import { BadRequestException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import { SecretsService } from '../../common/secrets.service.js';
import { id, pagination, type Input } from '../../common/input.js';

/** Go任务历史列表投影；历史记录永不触发调度、扣费或上游请求。 */
@Injectable()
export class TaskHistoryService {
 /** @param database 唯一数据库。 @param secrets 仅用于白名单投影private_data，不向调用方返回原对象。 */
 constructor(private readonly database: DatabaseService, private readonly secrets: SecretsService) {}
 /**
  * 按Go字段过滤实际持久历史，普通用户始终绑定本人而非查询参数。
  * @param query 前端platform/task_id/action/status/time/channel筛选。
  * @param viewer 当前会话角色和用户ID。
  * @param self true强制本人视图，管理员也不能借此读取root信息。
  * @returns Go分页，data=null；用户channel_id=0；私密字段按角色白名单投影。
  */
 async list(query: Record<string, string>, viewer: { id: number; role: number }, self: boolean) {
  const page = pagination(query); if (!Number.isSafeInteger(page.offset)) throw new BadRequestException('Invalid pagination'); const params: unknown[] = []; const where: string[] = [];
  /** @param sql 仅内部固定列的条件。 @param value 对外值只作参数绑定。 */
  const bind = (sql: string, value: unknown) => { params.push(value); where.push(`${sql}$${params.length}`); };
  if (self) bind('t.user_id=', viewer.id);
  for (const field of ['platform', 'task_id', 'action', 'status']) if (query[field]) bind(`t.${field}=`, query[field]);
  if (!self && query.channel_id) bind('t.channel_id=', id(query.channel_id));
  // Go时间筛选使用submit_time；非法非数字时间与Go ParseInt失败一样不筛选。
  for (const [field, operator] of [['start_timestamp', '>='], ['end_timestamp', '<=']]) if (/^-?\d+$/u.test(query[field] ?? '') && Number.isSafeInteger(Number(query[field])) && Number(query[field]) !== 0) bind(`t.submit_time${operator}`, Number(query[field]));
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const count = Number((await this.database.query(`SELECT count(*)::text AS count FROM task_history t ${clause}`, params)).rows[0]!.count);
  // rows保留删除前任务；Go按scoped用户缓存补名，软删除及金融空壳均不能再补用户名。
  const rows = (await this.database.query(`SELECT t.*,u.username FROM task_history t LEFT JOIN users u ON u.id=t.user_id AND u.deleted_at IS NULL ${clause} ORDER BY t.id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [...params, page.page_size, page.offset])).rows;
  return { page: page.page, page_size: page.page_size, total: count, items: rows.map((row) => this.project(row, self ? 1 : viewer.role, !self)) };
 }
 /** @param row 来源任务和用户名。 @param role 实际视图角色。 @param fillUser 是否管理端用户名。 @returns Go TaskDto白名单，绝不包含key/完整private_data/data。 */
 project(row: Input, role: number, fillUser: boolean): Input {
  const output: Input = {};
  for (const field of ['id', 'created_at', 'updated_at', 'user_id', 'channel_id', 'quota', 'submit_time', 'start_time', 'finish_time']) { const value = Number(row[field]); if (!Number.isSafeInteger(value)) throw new Error('Unsafe task history integer'); output[field] = value; }
  for (const field of ['task_id', 'platform', 'action', 'status', 'fail_reason', 'progress']) output[field] = row[field];
  output.group = row.group_name; output.properties = row.properties ?? null; output.data = null;
  if (role < 10) output.channel_id = 0; if (fillUser && row.username) output.username = row.username;
  // Go空private_data/null均为零值；损坏非对象不能扩散到公共响应。
  const rawPrivate = row.private_data_ciphertext ? this.secrets.decrypt(String(row.private_data_ciphertext)) : '';
  const decoded: unknown = rawPrivate.trim() ? JSON.parse(rawPrivate) : null;
  if (decoded !== null && (typeof decoded !== 'object' || Array.isArray(decoded))) throw new Error('Invalid private task state');
  const privateData = decoded as Input | null ?? {};
  if (output.status === 'SUCCESS' && /^(?:https?:|data:|\/)/iu.test(String(output.fail_reason).trim())) output.fail_reason = '';
  if (privateData.result_discarded === true) output.result_discarded = true;
  // 原版已有legacy adapter可取回时才宣称legacy_video_available，本host尚无该能力，不伪造true。
  if (role >= 10) {
   const execution = (privateData.execution ?? {}) as Input; const plugin = execution.task_plugin as Input | undefined;
   const info: Input = {}; if (typeof execution.request_id === 'string' && execution.request_id) info.request_id = execution.request_id; if (typeof execution.request_path === 'string' && execution.request_path) info.request_path = execution.request_path;
   if (plugin && typeof plugin.key === 'string') { const author = plugin.author as Input | undefined; info.task_plugin = { key: plugin.key, name: plugin.name ?? '', version: plugin.version ?? '', ...(author && typeof author.name === 'string' ? { author: { name: author.name, ...(typeof author.url === 'string' ? { url: author.url } : {}) } } : {}) }; }
   if (Object.keys(info).length) output.admin_info = info;
   if (role >= 100) { const root: Input = {}; if (typeof privateData.upstream_task_id === 'string' && privateData.upstream_task_id) root.upstream_task_id = privateData.upstream_task_id; if (typeof privateData.node_name === 'string' && privateData.node_name) root.node_name = privateData.node_name; if (plugin && typeof plugin.key === 'string') root.task_plugin = { key: plugin.key, version: plugin.version ?? '', api_version: plugin.api_version ?? 1, generation: plugin.generation ?? 0 }; if (Object.keys(root).length) output.root_info = root; }
  }
  return output;
 }
}
