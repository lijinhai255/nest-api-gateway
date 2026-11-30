import { BadRequestException, Injectable } from '@nestjs/common';
import { SecretsService } from '../../common/secrets.service.js';
import { readGoOptions } from '../../infrastructure/settings/go-options.js';
import { resolveGroupPolicy } from '../../infrastructure/settings/group-policy.js';
import { DatabaseService } from '../../infrastructure/database/database.service.js';

/** PerformanceMeasurement 必须由实际 Relay 结束路径提供，不能由用户 HTTP 输入。 */
export interface PerformanceMeasurement {
  /** 完整成功/真实上游失败/取消或业务拒绝，不根据扣费终态猜测。 */ outcome: 'success' | 'failure' | 'ignored';
  /** 首内容响应延迟毫秒；没有观测到时省略，不能补零。 */ ttftMs?: number;
  /** 实际生成耗时毫秒；非流可使用完整延迟，未知时省略。 */ generationMs?: number;
  /** Relay已验证的有效分组，不能由公开HTTP测量接口传入。 */ group?: string;
}
/** Bucket 是数据库按模型/小时聚合的计数；并非 Go Redis 指标副本。 */
interface Bucket { group: string; model: string; ts: number; requests: number; successes: number; latency: number; ttft: number; ttftCount: number; output: number; generation: number }
/** Counters 是窗口中所有实际样本的加权计数。 */
type Counters = Omit<Bucket, 'group' | 'model' | 'ts'>;

/**
 * 合并真实样本计数，不对逐小时百分比求平均。
 * @param rows 小时桶数组。
 * @returns 请求数加权的总计数。
 */
function totals(rows: Bucket[]): Counters {
  return rows.reduce((sum, row) => ({ requests: sum.requests + row.requests, successes: sum.successes + row.successes, latency: sum.latency + row.latency, ttft: sum.ttft + row.ttft, ttftCount: sum.ttftCount + row.ttftCount, output: sum.output + row.output, generation: sum.generation + row.generation }), { requests: 0, successes: 0, latency: 0, ttft: 0, ttftCount: 0, output: 0, generation: 0 });
}
/**
 * 生成 Go Summary 相同字段与四舍五入；无样本返回 null。
 * @param counts 实际样本加权计数。
 * @returns 三字段摘要；未知样本不伪造成功率。
 */
function summary(counts: Counters) {
  if (!counts.requests) return null;
  return { avg_latency_ms: Math.floor(counts.latency / counts.requests), success_rate: Math.round(counts.successes / counts.requests * 10000) / 100, avg_tps: counts.generation > 0 ? Math.round(counts.output / counts.generation * 100000) / 100 : 0 };
}
/**
 * 构造 Go 小时点；TTFT/TPS 的零表示该指标没有有效测量，遵循原协议。
 * @param row 单个实际非空小时的计数。
 * @returns 原 Go BucketPoint 字段。
 */
function point(row: Bucket) {
  return { ts: row.ts, avg_ttft_ms: row.ttftCount ? Math.floor(row.ttft / row.ttftCount) : 0, avg_latency_ms: Math.floor(row.latency / row.requests), success_rate: row.successes / row.requests * 100, avg_tps: row.generation > 0 ? row.output / row.generation * 1000 : 0 };
}

/** PostgreSQL 样本聚合，保持 Go HTTP 契约，不宣称与 Go Redis 热桶同源。 */
@Injectable()
export class PerformanceService {
  /**
   * 注入独立 Nest 数据库。
   * @param database usage_logs/ledger 所属唯一连接池。
   * @param secrets 解密Go可见组配置，不向客户端输出凭证。
   */
  constructor(private readonly database: DatabaseService, private readonly secrets: SecretsService) {}

  /** @param userGroup 数据库所属组。 @param dashboard true允许配置的所有倍率组，管理员调用。 @returns Go相同的可见组集合，空数组表示不可读任何样本。 */
  async allowedGroups(userGroup: string, dashboard = false): Promise<string[]> {
    // policy与模型目录共用纯函数，不引入模块环依赖；root公开查询也不能绕过可见性。
    const policy = resolveGroupPolicy(await readGoOptions(this.database, this.secrets), userGroup);
    return dashboard ? [...Object.keys(policy.ratios), 'auto'] : [...policy.selectable, ...(Object.hasOwn(policy.groups,'auto') ? ['auto'] : [])];
  }

  /**
   * 按 Go queryWindow 归一窗口：当前残缺小时加之前完整小时，最多30天。
   * @param raw 来自 hours 参数，非法/非正值使用24。
   * @returns Unix 秒窗口边界与归一小时数。
   */
  window(raw?: string) {
    // hours 先按 Go 64位 Atoi 范围读取，再钳到720，避免JS安全整数边界改变合法Go输入。
    let hours = 24;
    if (typeof raw === 'string' && raw.length <= 20 && /^[+-]?\d+$/u.test(raw)) {
      const parsed = BigInt(raw);
      if (parsed > 0n && parsed <= 9223372036854775807n) hours = Number(parsed > 720n ? 720n : parsed);
    }
    const end = Math.floor(Date.now() / 1000);
    return { start: end - end % 3600 - (hours - 1) * 3600, end, hours };
  }

  /**
   * 单次记录真实测量；同一请求重放不能覆盖第一次结束路径。
   * @param requestId 已落 usage_logs 的请求 UUID，不创建虚拟日志。
   * @param measurement Relay 实际观测，遗漏值保留 NULL。
   * @returns 首次更新为 true；日志不存在或已经记录为 false。
   * @throws 非法 UUID/枚举/毫秒值时返回400。
   */
  async recordPerformance(requestId: string, measurement: PerformanceMeasurement): Promise<boolean> {
    if (!/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/iu.test(requestId) || !['success', 'failure', 'ignored'].includes(measurement.outcome)) throw new BadRequestException('Invalid performance measurement');
    for (const value of [measurement.ttftMs, measurement.generationMs]) if (value !== undefined && (!Number.isSafeInteger(value) || value < 0 || value > 2147483647)) throw new BadRequestException('Invalid performance duration');
    if (measurement.group !== undefined && (!measurement.group || measurement.group.length > 256)) throw new BadRequestException('Invalid performance group');
    // result 只补测量列，不修改余额、token用量、日志类型或财务终态。
    const result = await this.database.query('UPDATE usage_logs SET perf_outcome=$2,ttft_ms=$3,generation_ms=$4,group_name=COALESCE($5,group_name) WHERE request_id=$1 AND perf_outcome IS NULL RETURNING id', [requestId, measurement.outcome, measurement.ttftMs ?? null, measurement.generationMs ?? null, measurement.group ?? null]);
    return result.rowCount === 1;
  }

  /**
   * 查询实际可判断的健康样本，未知失败/取消不混进分母；旧 settled 可确定成功。
   * @param start 查询起点 Unix 秒。
   * @param end 查询终点 Unix 秒。
   * @param model 可选精确模型过滤。
   * @param allowed 服务端已验证可见组；空集合返回无样本。
   * @returns 按模型、小时排序的非空桶。
   */
  private async buckets(start: number, end: number, model?: string, allowed: string[] = ['default']): Promise<Bucket[]> {
    if (!allowed.length) return [];
    // rows仅合并真实Go桶与新Nest测量；历史日志没有ledger，且显式排除以免未来重建导致双计数。
    const rows = await this.database.query(`WITH samples AS (
      SELECT l.*,COALESCE(l.perf_outcome,CASE WHEN b.state='settled' AND l.type=2 THEN 'success' END) AS outcome,
      COALESCE(l.generation_ms,CASE WHEN NOT l.is_stream THEN round(l.use_time*1000) END) AS duration
      FROM usage_logs l JOIN billing_ledger b USING(request_id) WHERE NOT l.is_historical AND l.created_at BETWEEN $1 AND $2 AND l.group_name=ANY($3::text[]) AND ($4::text IS NULL OR l.model_name=$4)
    ), counters AS (
      SELECT group_name,model_name,(created_at-created_at%3600) AS ts,count(*) AS requests,
      count(*) FILTER(WHERE outcome='success') AS successes,COALESCE(sum(GREATEST(round(use_time*1000),0)),0) AS latency,
      COALESCE(sum(ttft_ms),0) AS ttft,count(ttft_ms) AS ttft_count,
      COALESCE(sum(CASE WHEN completion_tokens>0 AND duration>0 THEN completion_tokens ELSE 0 END),0) AS output,
      COALESCE(sum(CASE WHEN completion_tokens>0 AND duration>0 THEN duration ELSE 0 END),0) AS generation
      FROM samples WHERE outcome IN('success','failure') GROUP BY group_name,model_name,(created_at-created_at%3600)
      UNION ALL
      SELECT group_name,model_name,bucket_ts,request_count,success_count,total_latency_ms,ttft_sum_ms,ttft_count,output_tokens,generation_ms
      FROM go_perf_metrics WHERE bucket_ts BETWEEN $1 AND $2 AND group_name=ANY($3::text[]) AND ($4::text IS NULL OR model_name=$4)
    ) SELECT group_name,model_name AS model,ts,sum(requests) AS requests,sum(successes) AS successes,sum(latency) AS latency,sum(ttft) AS ttft,sum(ttft_count) AS ttft_count,sum(output) AS output,sum(generation) AS generation FROM counters GROUP BY group_name,model_name,ts HAVING sum(requests)>0 ORDER BY model_name,ts,group_name`,[start,end,allowed,model??null]);
    return rows.rows.map(row => ({group:String(row.group_name),model:String(row.model),ts:Number(row.ts),requests:Number(row.requests),successes:Number(row.successes),latency:Number(row.latency),ttft:Number(row.ttft),ttftCount:Number(row.ttft_count),output:Number(row.output),generation:Number(row.generation)}));
  }

  /** @param rows 含组维度的真实桶。 @returns 按模型/小时合并，用计数加权而非平均组成功率。 */
  private merged(rows: Bucket[]): Bucket[] {
    // buckets以JSON数组为key避免模型名/组名的分隔符碰撞；所有计数均累计。
    const buckets = new Map<string,Bucket>();
    for (const row of rows) {
      const key=JSON.stringify([row.model,row.ts]); const previous=buckets.get(key);
      buckets.set(key,{...row,group:'',...totals(previous?[previous,row]:[row])});
    }
    return [...buckets.values()].sort((a,b)=>a.model.localeCompare(b.model)||a.ts-b.ts);
  }

  /**
   * 模型明细，包括可见组小时曲线；空结果保持 summary:null、groups/series 空数组。
   * @param model 精确模型名，必填。
   * @param rawHours 原 hours 参数。
   * @param group 可选精确组过滤。
   * @param allowed 当前身份可见组，默认只读default。
   * @returns Go QueryResult 相同字段。
   */
  async detail(model: string, rawHours?: string, group?: string, allowed: string[] = ['default']) {
    if (typeof model !== 'string' || !model) throw new BadRequestException('model is required');
    // window/rows分别固定时钟边界和已授权桶；显式隐藏组不能扩大allowed。
    const window = this.window(rawHours);
    const rows = await this.buckets(window.start,window.end,model,group?allowed.filter(name=>name===group):allowed);
    const groups = [...new Set(rows.map(row=>row.group))].sort().map(name=>{
      const samples=rows.filter(row=>row.group===name); const count=totals(samples);
      return {group:name,avg_ttft_ms:count.ttftCount?Math.floor(count.ttft/count.ttftCount):0,avg_latency_ms:Math.floor(count.latency/count.requests),success_rate:count.successes/count.requests*100,avg_tps:count.generation>0?count.output/count.generation*1000:0,series:samples.map(point)};
    });
    return {model_name:model,series_schema:'dbcd0a3c01b55203',summary:summary(totals(rows)),series:this.merged(rows).map(point),window_start:window.start,window_end:window.end,groups};
  }

  /**
   * 按 Go 最近非空小时语义汇总模型，模型按样本数降序。
   * @param rawHours 原 hours 参数。
   * @param recentModels 最近状态请求的模型，最多50项、7天内最后24个非空小时。
   * @param allowed 当前身份可见组。
   * @returns Go SummaryAllResult 相同字段，空 recent map 按 omitempty 省略。
   */
  async all(rawHours?: string, recentModels: string[] = [], allowed: string[] = ['default']) {
    if (!Array.isArray(recentModels) || recentModels.some((model) => typeof model !== 'string') || recentModels.length > 50) throw new BadRequestException('Invalid parameters');
    const window = this.window(rawHours);
    // recentStart 与主窗口共用同一服务器时钟快照，跨整点也不漂移。
    const recentStart = window.end - window.end % 3600 - 167 * 3600;
    const earliest = recentModels.length ? Math.min(window.start, recentStart) : window.start;
    const rows = this.merged(await this.buckets(earliest, window.end, undefined, allowed));
    const recent: Record<string, Array<{ ts: number; success_rate: number }>> = {};
    const requested = new Set(recentModels.filter(Boolean));
    for (const model of requested) {
      const points = rows.filter((row) => row.model === model && row.ts >= recentStart).slice(-24).map((row) => ({ ts: row.ts, success_rate: Math.round(row.successes / row.requests * 10000) / 100 }));
      if (points.length) Object.defineProperty(recent, model, { value: points, enumerable: true });
    }
    const included = rows.filter((row) => row.ts >= (recent[row.model]?.[0]?.ts ?? window.start));
    const names = [...new Set(included.map((row) => row.model))];
    const models = names.map((model) => {
      const samples = included.filter((row) => row.model === model);
      const count = totals(samples);
      return { model_name: model, ...summary(count)!, recent_success_series: samples.map((row) => ({ ts: row.ts, success_rate: Math.round(row.successes / row.requests * 10000) / 100 })), count: count.requests };
    }).sort((a, b) => b.count - a.count || a.model_name.localeCompare(b.model_name)).map(({ count: _count, ...model }) => model);
    return { summary: summary(totals(included)), window_start: window.start, window_end: window.end, models, ...(Object.keys(recent).length ? { recent_success_series: recent } : {}) };
  }

  /**
   * 提供真实延迟分位数给后续扩展，原 Go 性能响应没有这些字段，因此不注入其契约。
   * @param rawHours 同性能页窗口。
   * @returns 实际健康样本数和 p50/p95/p99 毫秒；无样本各分位为null。
   */
  async latencyPercentiles(rawHours?: string) {
    const window = this.window(rawHours);
    const result = await this.database.query(`SELECT count(*)::text AS count,percentile_cont(ARRAY[0.5,0.95,0.99]) WITHIN GROUP(ORDER BY l.use_time*1000) AS percentiles FROM usage_logs l JOIN billing_ledger b USING(request_id) WHERE l.created_at BETWEEN $1 AND $2 AND COALESCE(l.perf_outcome,CASE WHEN b.state='settled' AND l.type=2 THEN 'success' END) IN('success','failure')`, [window.start, window.end]);
    const row = result.rows[0]!;
    const percentiles = row.percentiles as number[] | null;
    return { request_count: Number(row.count), p50_ms: percentiles?.[0] ?? null, p95_ms: percentiles?.[1] ?? null, p99_ms: percentiles?.[2] ?? null };
  }
}
