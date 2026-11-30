import { BadRequestException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import { id, pagination } from '../../common/input.js';

/** 用户用量与管理员统计，只查询持久化流水，不生成虚拟请求记录。 */
@Injectable()
export class UsageService {
  /**
   * 注入账务日志所用数据库。
   * @param database 保存 usage_logs 和用户资料的 PostgreSQL 服务。
   */
  constructor(private readonly database: DatabaseService) {}

  /**
   * 构造有参数绑定的查询条件，用户自身查询总是强制 user_id。
   * @param query 来自 HTTP 的筛选参数。
   * @param ownerId 自身查询的用户 ID；root 全站查询省略。
   * @returns SQL 条件和独立参数数组，绝不拼接客户端列名。
   */
  private filter(query: Record<string, string>, ownerId?: number) {
    // clauses/values 逐项绑定筛选；表别名由服务固定，不接受任意 SQL。
    const clauses: string[] = [];
    const values: unknown[] = [];
    /** 将一个受控字段表达式与外部参数绑定。 */
    const add = (column: string, value: unknown, operator = '=') => { values.push(value); clauses.push(`${column}${operator}$${values.length}`); };
    if (ownerId !== undefined) add('l.user_id', ownerId);
    for (const [field, column] of [['model_name', 'l.model_name'], ['username', 'u.username'], ['token_name', 'k.name'], ['request_id', 'l.request_id::text']] as const) if (query[field]) add(column, query[field]);
    if (query.channel) add('l.channel', id(query.channel));
    if (query.type && query.type !== '0') add('l.type', id(query.type));
    if (query.group && query.group !== 'default') clauses.push('false');
    if (query.upstream_request_id) throw new BadRequestException('Upstream request ID filtering is not supported');
    for (const [field, operator] of [['start_timestamp', '>='], ['end_timestamp', '<=']] as const) {
      if (query[field] && query[field] !== '0') add('l.created_at', id(query[field]), operator);
    }
    return { where: clauses.length ? clauses.join(' AND ') : 'true', values };
  }

  /**
   * 查询分页请求日志，保持前端字段与数字类型一致。
   * @param query 筛选和分页请求。
   * @param ownerId 自身查询身份；root 可省略以查看全站。
   * @returns 管理端分页数据，包含真实 token、费用、耗时及不确定账务原因。
   */
  async logs(query: Record<string, string>, ownerId?: number) {
    // filter/page/join 为本次查询共用条件、分页和固定关联结构。
    const filter = this.filter(query, ownerId);
    const page = pagination(query);
    const join = 'FROM usage_logs l JOIN users u ON u.id=l.user_id LEFT JOIN api_keys k ON k.id=l.token_id LEFT JOIN channels c ON c.id=l.channel';
    const count = await this.database.query(`SELECT count(*) AS total ${join} WHERE ${filter.where}`, filter.values);
    const records = await this.database.query(`SELECT l.*,u.username,COALESCE(k.name,'') AS token_name,COALESCE(c.name,'') AS channel_name ${join} WHERE ${filter.where} ORDER BY l.id DESC LIMIT $${filter.values.length + 1} OFFSET $${filter.values.length + 2}`, [...filter.values, page.page_size, page.offset]);
    return { ...page, offset: undefined, total: Number(count.rows[0].total), items: records.rows.map((row) => ({ ...row, id: Number(row.id), user_id: Number(row.user_id), token_id: row.token_id === null ? 0 : Number(row.token_id), channel: Number(row.channel), created_at: Number(row.created_at), quota: Number(row.quota), use_time: Number(row.use_time), group: 'default', other: '{}' })) };
  }

  /**
   * 汇总筛选范围内费用及最近一分钟请求/token。
   * @param query 同日志筛选条件。
   * @param ownerId 强制自身身份；root 可省略。
   * @returns quota 为范围总费用，rpm/tpm 为其中最近60秒的成功量。
   */
  async stats(query: Record<string, string>, ownerId?: number) {
    // filter 限定身份与时间窗口，结果只使用成功结算记录。
    const filter = this.filter(query, ownerId);
    const record = (await this.database.query(`SELECT COALESCE(sum(l.quota),0) AS quota,count(*) FILTER(WHERE l.created_at>=extract(epoch FROM now())-60 AND l.type=2) AS rpm,COALESCE(sum(l.prompt_tokens+l.completion_tokens) FILTER(WHERE l.created_at>=extract(epoch FROM now())-60 AND l.type=2),0) AS tpm FROM usage_logs l JOIN users u ON u.id=l.user_id LEFT JOIN api_keys k ON k.id=l.token_id WHERE ${filter.where}`, filter.values)).rows[0];
    return { quota: Number(record.quota), rpm: Number(record.rpm), tpm: Number(record.tpm) };
  }

  /**
   * 聚合仪表盘时序或调用流向，均来自成功账务记录。
   * @param query 时间窗口和用户筛选。
   * @param ownerId 自身查询用户；root 全站查询省略。
   * @param flow true 返回用户/令牌/渠道维度，false 返回小时模型维度。
   * @returns 真实聚合数组，空数据库返回空数组。
   */
  async data(query: Record<string, string>, ownerId: number | undefined, flow: boolean) {
    // filter/dimensions 固定聚合维度，客户端不能注入 GROUP BY 内容。
    const filter = this.filter(query, ownerId);
    const dimensions = flow ? "l.user_id,u.username,l.token_id,COALESCE(k.name,'') AS token_name,l.channel AS channel_id,COALESCE(c.name,'') AS channel_name,l.model_name" : 'floor(l.created_at/3600)*3600 AS created_at,l.user_id,u.username,l.model_name';
    const groups = flow ? "l.user_id,u.username,l.token_id,k.name,l.channel,c.name,l.model_name" : 'floor(l.created_at/3600)*3600,l.user_id,u.username,l.model_name';
    const records = await this.database.query(`SELECT ${dimensions},sum(l.prompt_tokens+l.completion_tokens) AS token_used,count(*) AS count,sum(l.quota) AS quota FROM usage_logs l JOIN users u ON u.id=l.user_id LEFT JOIN api_keys k ON k.id=l.token_id LEFT JOIN channels c ON c.id=l.channel WHERE l.type=2 AND ${filter.where} GROUP BY ${groups} ORDER BY min(l.created_at)`, filter.values);
    return records.rows.map((row) => ({ ...row, user_id: Number(row.user_id), ...(flow ? { token_id: Number(row.token_id ?? 0), channel_id: Number(row.channel_id), use_group: 'default' } : { created_at: Number(row.created_at) }), token_used: Number(row.token_used), count: Number(row.count), quota: Number(row.quota) }));
  }

  /**
   * 列出尚未确认费用的预留，供 root 对账，不自动退款。
   * @returns 最多100条未结算流水；不含秘密、提示词或模型输出。
   */
  async pending() {
    // records 按创建先后列出未知账务，进程崩溃残留的 reserved 同样可见。
    const records = await this.database.query("SELECT request_id,user_id,key_id,channel_id,model_name,state,reserved,created_at FROM billing_ledger WHERE state IN ('reserved','pending') ORDER BY created_at LIMIT 100");
    return records.rows.map((row) => ({ ...row, user_id: Number(row.user_id), key_id: row.key_id === null ? null : Number(row.key_id), channel_id: Number(row.channel_id), reserved: Number(row.reserved) }));
  }
}
