import { Injectable, HttpException, BadRequestException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import { integer } from '../../common/input.js';
import { chargePrice, validatedUsage } from '../pricing/pricing.engine.js';
import { decimal } from '../pricing/pricing.decimal.js';
import { compileBillingExpression } from '../pricing/expression/parser.js';
import { TIME_FUNCTIONS } from '../pricing/expression/types.js';
import type { PriceSnapshot, PricingUsage } from '../pricing/pricing.types.js';

/** 已校验的上游 token 用量；只接受完整、非负安全整数。 */
export interface TokenUsage extends PricingUsage {}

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
  /** 旧预览输入单价；未提供priceSnapshot时必填，允许显式0。 */
  inputRate?: number;
  /** 旧预览输出单价；未提供priceSnapshot时必填，允许显式0。 */
  outputRate?: number;
  /** 新计价服务quote返回的不可变快照，含绑定过的请求/时间事实。 */
  priceSnapshot?: PriceSnapshot;
  /** 实际路由组；省略取快照组，无快照时为default。 */
  groupName?: string;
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
    integer(input.amount, 0, 0);
    // snapshot/groupName在等待事务前完成独立克隆，调用方后续修改不能改变这笔价格。
    const snapshot=input.priceSnapshot===undefined?undefined:structuredClone(input.priceSnapshot);
    const groupName=input.groupName??snapshot?.group??'default';
    if(typeof groupName!=='string'||!groupName.trim()||groupName.length>256)throw new BadRequestException('Invalid billing group');
    if(snapshot){
      if(snapshot.schema!==1||snapshot.model!==input.model||snapshot.group!==groupName||!['ratio','fixed','expression','legacy'].includes(snapshot.mode))throw new BadRequestException('Price snapshot does not match this request');
      // 所有倍率必须是有界十进制字符串；数据库损坏/内部调用缺失不可变成免费请求。
      for(const rate of [snapshot.modelRatio,snapshot.completionRatio,snapshot.cacheRatio,snapshot.createCacheRatio,snapshot.imageRatio,snapshot.audioRatio,snapshot.audioCompletionRatio,snapshot.groupRatio]){
        if(typeof rate!=='string')throw new BadRequestException('Invalid price snapshot');decimal(rate);
      }
      if(snapshot.mode==='fixed')decimal(snapshot.modelPrice??'');
      if(snapshot.mode==='legacy'){integer(snapshot.legacyInputRate,0,0,1000000);integer(snapshot.legacyOutputRate,0,0,1000000);}
      if(snapshot.mode==='expression'){
        const compiled=compileBillingExpression(snapshot.expression??'');
        if(compiled.status!=='ready'||['u','param','header',...TIME_FUNCTIONS].some(name=>compiled.functions.has(name)))throw new BadRequestException('Billing expression must be bounded and bound before reservation');
      }
    }else if(input.inputRate===undefined||input.outputRate===undefined)throw new BadRequestException('A pricing snapshot or legacy rates are required');
    // 整数列仅供旧流水兼容，新十进制价格由price_snapshot承载。
    const inputRate=snapshot?0:integer(input.inputRate,0,0,1000000),outputRate=snapshot?0:integer(input.outputRate,0,0,1000000);
    return this.database.transaction(async (client) => {
      // user 在整个预算检查和扣减期间持有行锁，串行化同用户并发请求。
      const user = (await client.query('SELECT quota,status FROM users WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [input.userId])).rows[0];
      if (!user || user.status !== 1) throw new HttpException('User unavailable', 403);
      if (Number(user.quota) < input.amount) throw new HttpException('Insufficient quota for request budget', 402);
      if (input.keyId !== undefined) {
        // key 同时检查数据库当前状态，防止鉴权后被禁用或删除的令牌继续出站。
        const key = (await client.query('SELECT * FROM api_keys WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL FOR UPDATE', [input.keyId, input.userId])).rows[0];
        if (!key || key.status !== 1 || (Number(key.expired_time) !== -1 && Number(key.expired_time) <= Date.now() / 1000)) throw new HttpException('API key unavailable', 401);
        if (!key.unlimited_quota && Number(key.remain_quota) < input.amount) throw new HttpException('Insufficient API key quota for request budget', 402);
        await client.query('UPDATE api_keys SET remain_quota=CASE WHEN unlimited_quota THEN remain_quota ELSE remain_quota-$1 END,accessed_time=$2 WHERE id=$3', [input.amount, Math.floor(Date.now() / 1000), input.keyId]);
      }
      await client.query('UPDATE users SET quota=quota-$1 WHERE id=$2', [input.amount, input.userId]);
      // requestId 只在提交预留时产生；数据库唯一约束防止同请求重复入账。
      const requestId = randomUUID();
      await client.query("INSERT INTO billing_ledger(request_id,user_id,key_id,channel_id,model_name,state,reserved,input_rate,output_rate,is_stream,price_snapshot,group_name) VALUES($1,$2,$3,$4,$5,'reserved',$6,$7,$8,$9,$10::jsonb,$11)", [requestId, input.userId, input.keyId ?? null, input.channelId, input.model, input.amount, inputRate, outputRate, input.stream, snapshot?JSON.stringify(snapshot):null, groupName]);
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
      // meteredUsage只在完整有界元数据通过后赋值；坏价格/用量必须保留预算而非退零。
      let meteredUsage:PricingUsage|undefined,charge=0,priceDetails:Record<string,unknown>={},validPrice=false;
      try{
        if(usage!==undefined)meteredUsage=validatedUsage(usage);
        if(meteredUsage){
          if(entry.price_snapshot){
            const priced=chargePrice(entry.price_snapshot as PriceSnapshot,meteredUsage);charge=priced.quota;priceDetails=priced.details;
          }else charge=meteredUsage.prompt_tokens*Number(entry.input_rate)+meteredUsage.completion_tokens*Number(entry.output_rate);
          validPrice=Number.isSafeInteger(charge)&&charge>=0;
        }
      }catch{/* 不记录原用量/价格异常细节；终态pending与冻结快照可供管理员对账。 */}
      // state 为终态，pending 保留整笔预算等待人工按上游账单对账。
      let state = outcome === 'failure' ? 'refunded' : outcome === 'success' && meteredUsage && validPrice && charge <= Number(entry.reserved) ? 'settled' : 'pending';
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
      // other保留Go日志展示字段及完整计数；无真实用量时usage为null，不能伪造0用量成功。
      const price=entry.price_snapshot as PriceSnapshot|null;
      const other={...priceDetails,usage:meteredUsage??null,...(price?{model_ratio:Number(price.modelRatio),completion_ratio:Number(price.completionRatio),cache_ratio:Number(price.cacheRatio),cache_creation_ratio:Number(price.createCacheRatio),group_ratio:Number(price.groupRatio),model_price:price.modelPrice===undefined?undefined:Number(price.modelPrice),use_price:price.mode==='fixed',billing_mode:price.mode==='expression'?'tiered_expr':price.mode==='legacy'?'legacy':'ratio',price_version:price.configuredVersion}:{billing_mode:'legacy'}),cache_tokens:meteredUsage?.cache_read_input_tokens??meteredUsage?.prompt_tokens_details?.cached_tokens??0,cache_creation_tokens:meteredUsage?.cache_creation_input_tokens??Math.max(meteredUsage?.prompt_tokens_details?.cache_creation_tokens??0,meteredUsage?.prompt_tokens_details?.cache_write_tokens??0,meteredUsage?.prompt_tokens_details?.cached_creation_tokens??0,meteredUsage?.prompt_tokens_details?.cache_creation_input_tokens??0),cache_creation_5m_tokens:meteredUsage?.cache_creation?.ephemeral_5m_input_tokens??meteredUsage?.claude_cache_creation_5_m_tokens??0,cache_creation_1h_tokens:meteredUsage?.cache_creation?.ephemeral_1h_input_tokens??meteredUsage?.claude_cache_creation_1_h_tokens??0};
      await client.query('UPDATE billing_ledger SET state=$1,quota=$2,finalized_at=now(),usage=$4::jsonb WHERE request_id=$3', [state, charge, requestId, meteredUsage?JSON.stringify(meteredUsage):null]);
      await client.query('INSERT INTO usage_logs(request_id,user_id,token_id,channel,model_name,type,quota,prompt_tokens,completion_tokens,use_time,is_stream,content,group_name,other) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)', [requestId, entry.user_id, entry.key_id, entry.channel_id, entry.model_name, state === 'settled' ? 2 : 5, charge, meteredUsage?.prompt_tokens??0, meteredUsage?.completion_tokens??0, Number.isFinite(elapsedMs)?Math.max(0, elapsedMs) / 1000:0, entry.is_stream, state === 'pending' ? pendingReason : state === 'refunded' ? 'Upstream request failed; reservation refunded' : '',entry.group_name,JSON.stringify(other)]);
      return { state, quota: charge };
    });
  }
}
