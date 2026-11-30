import { Injectable, HttpException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import { integer } from '../../common/input.js';

/** 已校验的上游 token 用量；只接受完整、非负安全整数。 */
export interface TokenUsage {
  /** 上游返回的输入 token 数。 */
  prompt_tokens: number;
  /** 上游返回的输出 token 数。 */
  completion_tokens: number;
}

/** Relay 在出站前提交的额度预留参数。 */
export interface ReservationInput {
  /** 已认证的真实用户主键。 */
  userId: number;
  /** 使用 API Key 时为令牌主键；Playground 不传。 */
  keyId?: number;
  /** 已选择渠道的主键，保留到历史流水。 */
  channelId: number;
  /** 对外模型名称，保持模型映射前的名字。 */
  model: string;
  /** 本次最大预算，整数额度单位。 */
  amount: number;
  /** 输入 token 的整数单价，在预留时快照。 */
  inputRate: number;
  /** 输出 token 的整数单价，在预留时快照。 */
  outputRate: number;
  /** 是否为流式请求，用于用量日志展示。 */
  stream: boolean;
}

/** 唯一额度修改入口：预留、幂等结算、失败退额和不确定账务保留。 */
@Injectable()
export class BillingService {
  /**
   * 注入真实 PostgreSQL 事务服务。
   * @param database 用户/令牌/流水共享的数据库。
   */
  constructor(private readonly database: DatabaseService) {}

  /**
   * 在出站前锁住用户及令牌并预留额度，余额不足时不会调用上游。
   * @param input Relay 根据输入字节上界及最大输出计算的预算和单价。
   * @returns 持久化请求 ID，供日志和幂等结算使用。
   * @throws HttpException 用户/令牌被禁用、过期或额度不足时拒绝。
   */
  async reserve(input: ReservationInput): Promise<{ requestId: string }> {
    integer(input.amount, 0, 1);
    return this.database.transaction(async (client) => {
      // user 在整个预算检查和扣减期间持有行锁，串行化同用户并发请求。
      const user = (await client.query('SELECT quota,status FROM users WHERE id=$1 FOR UPDATE', [input.userId])).rows[0];
      if (!user || user.status !== 1) throw new HttpException('User unavailable', 403);
      if (Number(user.quota) < input.amount) throw new HttpException('Insufficient quota for request budget', 402);
      if (input.keyId !== undefined) {
        // key 同时检查数据库当前状态，防止鉴权后被禁用或删除的令牌继续出站。
        const key = (await client.query('SELECT * FROM api_keys WHERE id=$1 AND user_id=$2 FOR UPDATE', [input.keyId, input.userId])).rows[0];
        if (!key || key.status !== 1 || (Number(key.expired_time) !== -1 && Number(key.expired_time) <= Date.now() / 1000)) throw new HttpException('API key unavailable', 401);
        if (!key.unlimited_quota && Number(key.remain_quota) < input.amount) throw new HttpException('Insufficient API key quota for request budget', 402);
        await client.query('UPDATE api_keys SET remain_quota=CASE WHEN unlimited_quota THEN remain_quota ELSE remain_quota-$1 END,accessed_time=$2 WHERE id=$3', [input.amount, Math.floor(Date.now() / 1000), input.keyId]);
      }
      await client.query('UPDATE users SET quota=quota-$1 WHERE id=$2', [input.amount, input.userId]);
      // requestId 只在提交预留时产生；数据库唯一约束防止同请求重复入账。
      const requestId = randomUUID();
      await client.query("INSERT INTO billing_ledger(request_id,user_id,key_id,channel_id,model_name,state,reserved,input_rate,output_rate,is_stream) VALUES($1,$2,$3,$4,$5,'reserved',$6,$7,$8,$9)", [requestId, input.userId, input.keyId ?? null, input.channelId, input.model, input.amount, input.inputRate, input.outputRate, input.stream]);
      return { requestId };
    });
  }

  /**
   * 结算已预留请求；无法确认上游用量时保留预留，禁止自动退额或伪造零用量。
   * @param requestId reserve 返回的唯一请求 ID。
   * @param outcome success 为完整成功，failure 为明确未成功，uncertain 为断流/未知用量。
   * @param usage 完整上游 token 用量；失败或不确定时可省略。
   * @param elapsedMs 从 Relay 开始到上游结束的耗时，单位毫秒。
   * @returns 最终状态和已确认费用；重复调用返回原状态且不重复扣退。
   */
  async finalize(requestId: string, outcome: 'success' | 'failure' | 'uncertain', usage: TokenUsage | undefined, elapsedMs: number): Promise<{ state: string; quota: number }> {
    return this.database.transaction(async (client) => {
      // entry 为当前账务流水，先锁定它使多个结束路径只能结算一次。
      const entry = (await client.query('SELECT * FROM billing_ledger WHERE request_id=$1 FOR UPDATE', [requestId])).rows[0];
      if (!entry) throw new Error('Unknown billing reservation');
      if (entry.state !== 'reserved') return { state: String(entry.state), quota: Number(entry.quota) };
      // validUsage/charge 只依据完整非负整数计费，异常数值不会转成虚假零费用。
      const validUsage = usage && Number.isSafeInteger(usage.prompt_tokens) && usage.prompt_tokens >= 0 && usage.prompt_tokens <= 1000000 && Number.isSafeInteger(usage.completion_tokens) && usage.completion_tokens >= 0 && usage.completion_tokens <= 1000000;
      let charge = validUsage ? usage.prompt_tokens * Number(entry.input_rate) + usage.completion_tokens * Number(entry.output_rate) : 0;
      // state 为终态，pending 保留整笔预算等待人工按上游账单对账。
      let state = outcome === 'failure' ? 'refunded' : outcome === 'success' && validUsage && Number.isSafeInteger(charge) && charge <= Number(entry.reserved) ? 'settled' : 'pending';
      if (state !== 'settled') charge = 0;
      // pendingReason 区分未知用量与在途余额修改，管理员可以按原因对账。
      let pendingReason = `Usage unconfirmed or exceeds budget; ${entry.reserved} quota units reserved pending reconciliation`;
      if (state !== 'pending') {
        // user/key 在退额之前重新锁定，防止请求期间补额造成安全整数边界溢出。
        const user = (await client.query('SELECT quota,used_quota,request_count FROM users WHERE id=$1 FOR UPDATE', [entry.user_id])).rows[0];
        const key = entry.key_id === null ? undefined : (await client.query('SELECT remain_quota,used_quota,unlimited_quota FROM api_keys WHERE id=$1 AND user_id=$2 FOR UPDATE', [entry.key_id, entry.user_id])).rows[0];
        const refund = Number(entry.reserved) - charge;
        // totals 包含所有即将累加的额度/计数，不允许数据库 CHECK 使终结反复回滚。
        const totals = [Number(user.quota) + refund, Number(user.used_quota) + charge, Number(user.request_count) + (state === 'settled' ? 1 : 0), ...(key ? [Number(key.used_quota) + charge, Number(key.remain_quota) + (key.unlimited_quota ? 0 : refund)] : [])];
        if (!totals.every((value) => Number.isSafeInteger(value) && value >= 0)) {
          state = 'pending'; charge = 0;
          pendingReason = `Balance changed during request; ${entry.reserved} quota units reserved pending reconciliation`;
        }
      }
      if (state !== 'pending') {
        // refund 是预留减最终费用，明确失败全额退回；更新仍通过用户行锁串行化。
        const refund = Number(entry.reserved) - charge;
        await client.query('UPDATE users SET quota=quota+$1,used_quota=used_quota+$2,request_count=request_count+$3 WHERE id=$4', [refund, charge, state === 'settled' ? 1 : 0, entry.user_id]);
        if (entry.key_id !== null) await client.query('UPDATE api_keys SET remain_quota=CASE WHEN unlimited_quota THEN remain_quota ELSE remain_quota+$1 END,used_quota=used_quota+$2 WHERE id=$3 AND user_id=$4', [refund, charge, entry.key_id, entry.user_id]);
      }
      await client.query('UPDATE billing_ledger SET state=$1,quota=$2,finalized_at=now() WHERE request_id=$3', [state, charge, requestId]);
      await client.query('INSERT INTO usage_logs(request_id,user_id,token_id,channel,model_name,type,quota,prompt_tokens,completion_tokens,use_time,is_stream,content) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)', [requestId, entry.user_id, entry.key_id, entry.channel_id, entry.model_name, state === 'settled' ? 2 : 5, charge, validUsage ? usage.prompt_tokens : 0, validUsage ? usage.completion_tokens : 0, Math.max(0, elapsedMs) / 1000, entry.is_stream, state === 'pending' ? pendingReason : state === 'refunded' ? 'Upstream request failed; reservation refunded' : '']);
      return { state, quota: charge };
    });
  }
}
