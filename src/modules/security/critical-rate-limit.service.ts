import { HttpException, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { createHash } from 'node:crypto';
import { DatabaseService } from '../../infrastructure/database/database.service.js';

/** @param name Go ENV名；@param fallback 默认整数；无值/解析失败按Go回退，不输出环境原值。 */
function integerOption(name: string, fallback: number): number {
  const value = process.env[name]; if (!value || !/^[+-]?\d+$/u.test(value)) return fallback;
  const parsed = Number(value); return Number.isSafeInteger(parsed) ? parsed : fallback;
}

/** Go CriticalRateLimit的CT/IP与UC/scope用户固定窗口，复用唯一PG池，跨进程原子。 */
@Injectable()
export class CriticalRateLimitService {
  /** 与Go strconv.ParseBool相同的常见合法值；非法值回退true。 */
  private readonly enabled: boolean;
  /** 默认20次、1200秒；CRITICAL_RATE_LIMIT/DURATION覆盖，不使用旧Nest5/5分钟。 */
  private readonly limit = integerOption('CRITICAL_RATE_LIMIT', 20);
  private readonly duration = integerOption('CRITICAL_RATE_LIMIT_DURATION', 1200);

  /** @param database 唯一持久化入口；配置只在启动快照，不从HTTP输入选限额。 */
  constructor(private readonly database: DatabaseService) {
    const configured = process.env.CRITICAL_RATE_LIMIT_ENABLE;
    this.enabled = configured === undefined || !['false', 'False', 'FALSE', '0', 'f', 'F'].includes(configured);
  }

  /**
   * 按来源中间件顺序先IP CT再可选用户UC桶；setup/enable只调用用户桶。
   * @param req 真实请求，req.ip遵守入口配置的可信代理链，未配置时退回socket；429设置Retry-After。
   * @param options ip默认true；userId/scope只由已认证业务调用方提供，scope隔离access-token与security-verification。
   * @returns 未超限完成；disabled不写计数；过期窗重置为第一次请求。
   * @throws 超限429，非法正数配置与存储异常500；不会降低认证或factor失败锁定。
   */
  async check(req: Request, options: { ip?: boolean; userId?: number; scope?: string } = {}): Promise<void> {
    if (!this.enabled) return;
    if (this.limit <= 0 || this.duration <= 0) throw new Error('Invalid critical rate limit configuration');
    // buckets都是服务器固定标记；IP桶在各关键身份路由共享，用户桶按scope隔离。
    const buckets: string[] = [];
    if (options.ip !== false) buckets.push(`CT:ip:${req.ip ?? req.socket?.remoteAddress ?? 'unknown'}`);
    if (options.userId !== undefined) {
      if (!Number.isSafeInteger(options.userId) || options.userId < 1 || !options.scope) throw new Error('Invalid rate limit identity');
      buckets.push(`UC:${options.scope}:user:${options.userId}`);
    }
    for (const identity of buckets) {
      // digest不把原始IP持久化为节流键；PG ON CONFLICT串行化并发increment/window判断。
      const digest = createHash('sha256').update(identity).digest('hex');
      const record = (await this.database.query(`INSERT INTO auth_throttles(bucket,attempts,window_start) VALUES($1,1,now())
        ON CONFLICT(bucket) DO UPDATE SET attempts=CASE WHEN auth_throttles.window_start<=now()-($2::double precision*interval '1 second') THEN 1 ELSE auth_throttles.attempts+1 END,
        window_start=CASE WHEN auth_throttles.window_start<=now()-($2::double precision*interval '1 second') THEN now() ELSE auth_throttles.window_start END
        RETURNING attempts,GREATEST(1,ceil(extract(epoch FROM window_start+($2::double precision*interval '1 second')-now()))) AS retry_after`, [digest, this.duration])).rows[0]!;
      if (Number(record.attempts) > this.limit) {
        req.res?.setHeader('Retry-After', String(record.retry_after));
        throw new HttpException({ success: false, code: 'RATE_LIMIT_EXCEEDED', message: 'Too many requests' }, 429);
      }
    }
  }
}
