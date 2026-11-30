import { adjustManualQuota } from './manual-quota-accounting.js';
import { validatePriceAdmission } from '../pricing/pricing.admission.js';
import type { ManualQuotaInput, ManualQuotaReceipt } from './manual-quota.types.js';
import { Injectable, HttpException, BadRequestException, ConflictException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import { integer } from '../../common/input.js';
import { chargePrice, validatedUsage } from '../pricing/pricing.engine.js';
import { decimal, MAX_REQUEST_QUOTA } from '../pricing/pricing.decimal.js';
import { compileBillingExpression } from '../pricing/expression/parser.js';
import { TIME_FUNCTIONS } from '../pricing/expression/types.js';
import type { SqlTransaction } from '../../infrastructure/database/database.types.js';
import { stableJson } from '../pricing/pricing.config.js';
import { chargeTaskPrice, validatedTaskFacts } from '../pricing/task-pricing.engine.js';
import type { TaskPriceSnapshot, TaskUsageFacts, TaskTerminalEvidence } from '../pricing/task-pricing.types.js';
import type { PriceSnapshot, PricingUsage } from '../pricing/pricing.types.js';
import type { SecretsService } from '../../common/secrets.service.js';
import { redeemWalletCredit, transferAffiliateCredit } from './wallet-accounting.js';
import { applyCreationCredits, readCreationPolicy } from './account-creation-accounting.js';
import { bootstrapRootCredit } from './root-bootstrap-accounting.js';
import type { RootBootstrapInput, RootBootstrapReceipt } from './root-bootstrap.types.js';
import type { AccountCreationCreditInput, AccountCreationPolicy, AccountCreationReceipt } from './account-creation.types.js';

/** 已校验的上游 token 用量；只接受完整、非负安全整数。 */
export interface TokenUsage extends PricingUsage {}

/** 已鉴权编排在请求admission时冻结的非秘密显示身份，不读取HTTP body中的同名字段。 */
export interface LogIdentity {
  /** admission时真实用户名；非空标记此行具有新live快照。 */ source_username:string;
  /** admission时API Key名称；Playground或真实空名称均为''，不能回退后来的Key名。 */ source_token_name:string;
}

/**
 * 仅复制内部admission的两个显示字段，防止调用方随后修改对象或夹带凭证元数据。
 * @param value 内部鉴权编排的名字；旧调用的DB锁内fallback也用此校验。
 * @returns 独立的非空用户名/可空令牌名快照，不执行数据库操作。
 * @throws 名称类型、长度或NUL非法时拒绝，不能把损坏元数据当legacy空快照。
 */
function copyLogIdentity(value:unknown):LogIdentity {
  if(!value||typeof value!=='object'||Array.isArray(value))throw new BadRequestException('Invalid admitted log identity');
  // names只从既定两个属性取值，未知字段永不写入账本或日志。
  const names=value as Record<string,unknown>;
  if(typeof names.source_username!=='string'||!names.source_username||names.source_username.length>256||names.source_username.includes('\0')||typeof names.source_token_name!=='string'||names.source_token_name.length>256||names.source_token_name.includes('\0'))throw new BadRequestException('Invalid admitted log identity');
  return{source_username:names.source_username,source_token_name:names.source_token_name};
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
  /** 内部鉴权编排的admission名字；旧直接调用省略时在额度锁内读取DB当前名称。 */
  logIdentity?:LogIdentity;
}

/** 任务宿主提供固定请求UUID，允许与job写入共享事务；不接受客户端任意价格。 */
export interface TaskReservationInput extends Omit<ReservationInput,'stream'|'priceSnapshot'|'inputRate'|'outputRate'> {
  /** 宿主生成并持久的请求UUID，同时用作幂等键。 */requestId:string;
  /** quoteTask返回的完整固定Schema/源码/事实快照。 */priceSnapshot:TaskPriceSnapshot;
  /** 任务不使用文本流式计数；省略视为false。 */stream?:false;
}

/** 唯一额度修改入口：预留、幂等结算、失败退额和不确定账务保留。 */
@Injectable()
export class BillingService {
  /**
   * 注入真实 PostgreSQL 事务服务。
   * @param database 用户/令牌/流水共享的数据库。
   */
  constructor(private readonly database: DatabaseService) {}

  /** @param input 已验证的服务端人工调整。 @returns 强原子journal；后提交展示失败不撤销成功资金。 */
  adjustUserWallet(input:ManualQuotaInput):Promise<ManualQuotaReceipt>{return adjustManualQuota(this.database,input);}

  /** @param input 首次新Root身份，不接受客户端金额。 @param client 已持设置/setup锁的同池活动事务。 @returns 原始固定100M收据；重试不重新授额，无注册奖励/日志/defaultKey副作用。 */
  bootstrapRootCredits(input: RootBootstrapInput, client: SqlTransaction): Promise<RootBootstrapReceipt> { return bootstrapRootCredit(this.database, input, client); }

  /** @param client 创建账户同一活动事务，须在邮箱/actor行锁之前调用。 @param secrets 解码当前Go配置。 @returns 持有共享设置锁并冻结非秘密策略；非法金额拒绝。 */
  readAccountCreationPolicy(client: SqlTransaction, secrets: SecretsService): Promise<AccountCreationPolicy> { return readCreationPolicy(this.database, client, secrets); }

  /** @param input 服务端真实创建上下文。 @param client 已持设置/身份锁的新用户事务。 @param secrets 共享配置解码。 @returns 同事务资金/系统日志收据；精确重试不重发，任一失败由宿主整体回滚。 */
  applyAccountCreationCredits(input: AccountCreationCreditInput, client: SqlTransaction, secrets: SecretsService): Promise<AccountCreationReceipt> { return applyCreationCredits(this.database, input, client, secrets); }

  /** @param userId 当前本人owner。 @param codeHash 兑换码SHA256，不记录明文。 @param secrets 既有支付gate解码。 @returns 同事务CAS及钱包入账成功的正额度；失败不消耗码。 */
  redeemWalletCode(userId:number,codeHash:string,secrets:SecretsService):Promise<number>{return redeemWalletCredit(this.database,userId,codeHash,secrets);}

  /** @param userId 当前本人owner。 @param amount 至少500000额度单位。 @param secrets 原版gate解码。 @returns 同事务推广扣减/钱包增加及审计完成，不影响模型预留。 */
  transferAffiliateQuota(userId:number,amount:number,secrets:SecretsService):Promise<void>{return transferAffiliateCredit(this.database,userId,amount,secrets);}

  /**
   * 在出站前锁住用户及令牌并预留额度，余额不足时不会调用上游。
   * @param input Relay 根据输入字节上界及最大输出计算的预算和单价。
   * @returns 持久化请求 ID，供日志和幂等结算使用。
   * @throws HttpException 用户/令牌被禁用、过期或额度不足时拒绝。
   */
  async reserve(input: ReservationInput): Promise<{ requestId: string }> {
    if(input.priceSnapshot?.kind==='task')throw new BadRequestException('Use task reservation for task pricing');
    return this.reserveRecord(input);
  }

  /**
   * 在宿主同一个QueryRunner中预留任务资金，稳定UUID串行化幂等重试。
   * @param input 服务端任务身份、真实quoteTask快照及预算。
   * @param client 现有活动事务，省略由Billing自行创建；传入时不提交/回滚宿主事务。
   * @returns 唯一请求ID；完全相同重试不重复扣款，冲突409。
   */
  async reserveTask(input:TaskReservationInput,client?:SqlTransaction):Promise<{requestId:string}>{
    integer(input.amount,0,0,MAX_REQUEST_QUOTA);
    if(typeof input.requestId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu.test(input.requestId)||input.priceSnapshot?.kind!=='task'||!['fixed','ratio','expression'].includes(input.priceSnapshot.mode)||input.priceSnapshot.task?.quotedQuota!==input.amount)throw new BadRequestException('Invalid task reservation');
    return this.reserveRecord({...input,stream:false},client,input.requestId.toLowerCase());
  }

  /** @param input 已由文本/任务入口区分的预留。 @param suppliedClient 同一宿主事务，省略自行开事务。 @param taskRequestId 任务稳定UUID；文本由服务端随机生成。 @returns 一次原子预留结果。 */
  private async reserveRecord(input:ReservationInput,suppliedClient?:SqlTransaction,taskRequestId?:string):Promise<{requestId:string}>{
    integer(input.amount, 0, 0);
    // admitted在任何异步等待前克隆；旧调用省略时稍后在原额度锁内读取DB名称。
    const admitted=input.logIdentity===undefined?undefined:copyLogIdentity(input.logIdentity);
    if(input.keyId===undefined&&admitted?.source_token_name)throw new BadRequestException('Playground log identity cannot name an API key');
    // snapshot/groupName在等待事务前完成独立克隆，调用方后续修改不能改变这笔价格。
    const snapshot=input.priceSnapshot===undefined?undefined:JSON.parse(JSON.stringify(input.priceSnapshot))as PriceSnapshot;
    const groupName=input.groupName??snapshot?.group??'default';
    if(typeof groupName!=='string'||!groupName.trim()||groupName.length>256)throw new BadRequestException('Invalid billing group');
    if(snapshot){
      if(snapshot.schema!==1||snapshot.model!==input.model||snapshot.group!==groupName||!['ratio','fixed','expression','legacy'].includes(snapshot.mode))throw new BadRequestException('Price snapshot does not match this request');
      // 所有倍率必须是有界十进制字符串；数据库损坏/内部调用缺失不可变成免费请求。
      for(const rate of [snapshot.modelRatio,snapshot.completionRatio,snapshot.cacheRatio,snapshot.createCacheRatio,snapshot.imageRatio,snapshot.audioRatio,snapshot.audioCompletionRatio,snapshot.groupRatio]){
        if(typeof rate!=='string')throw new BadRequestException('Invalid price snapshot');decimal(rate);
      }
      if(snapshot.mode==='fixed')decimal(snapshot.modelPrice??'');
      validatePriceAdmission(snapshot);
      if(snapshot.mode==='legacy'){integer(snapshot.legacyInputRate,0,0,1000000);integer(snapshot.legacyOutputRate,0,0,1000000);}
      if(snapshot.mode==='expression'){
        const compiled=compileBillingExpression(snapshot.expression??'',snapshot.expressionBound===true);
        if(compiled.status!=='ready'||['param','header',...TIME_FUNCTIONS].some(name=>compiled.functions.has(name))||(snapshot.kind==='task'?compiled.variables.size>0||compiled.functions.has('fixed'):compiled.functions.has('u')))throw new BadRequestException('Billing expression must be bounded and bound before reservation');
      }
      if(snapshot.kind==='task'){
        const task=snapshot as TaskPriceSnapshot;chargeTaskPrice(task,task.task.submissionFacts);
      }
    }else if(input.inputRate===undefined||input.outputRate===undefined)throw new BadRequestException('A pricing snapshot or legacy rates are required');
    // 整数列仅供旧流水兼容，新十进制价格由price_snapshot承载。
    const inputRate=snapshot?0:integer(input.inputRate,0,0,1000000),outputRate=snapshot?0:integer(input.outputRate,0,0,1000000);
    // work与job表写入共用宿主连接，不启动嵌套事务或第二连接池。
    const work=async (client:SqlTransaction):Promise<{requestId:string}>=>{
      if(taskRequestId){
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`task-billing:${taskRequestId}`]);
        const previous=(await client.query('SELECT * FROM billing_ledger WHERE request_id=$1 FOR UPDATE',[taskRequestId])).rows[0];
        if(previous){
          const same=Number(previous.user_id)===input.userId&&(previous.key_id===null?input.keyId===undefined:Number(previous.key_id)===input.keyId)&&Number(previous.channel_id)===input.channelId&&previous.model_name===input.model&&Number(previous.reserved)===input.amount&&previous.group_name===groupName&&previous.is_stream===input.stream&&stableJson(previous.price_snapshot)===stableJson(snapshot);
          if(!same)throw new ConflictException('Task reservation already exists with different billing facts');
          return{requestId:taskRequestId};
        }
      }
      // user 在整个预算检查和扣减期间持有行锁，串行化同用户并发请求。
      const user = (await client.query('SELECT username,quota,status FROM users WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [input.userId])).rows[0];
      if (!user || user.status !== 1) throw new HttpException('User unavailable', 403);
      // Go真正FreeModel才跳过钱包检查；默认预耗策略即使预算0也要求正余额。
      const freeModel=snapshot?.admission?.source==='go'&&snapshot.admission.freeModel===true;
      const requirePositive=snapshot?.mode!==undefined&&snapshot.mode!=='legacy'&&!freeModel;
      if(freeModel&&input.amount!==0)throw new BadRequestException('Free model cannot reserve a positive budget');
      if (!freeModel && (requirePositive&&Number(user.quota)<=0 || Number(user.quota)<input.amount)) throw new HttpException('Insufficient quota for request budget', 402);
      // tokenName只有通过相同额度/归属/状态检查的Key能提供，Playground保持空字符串。
      let tokenName:unknown='';
      if (input.keyId !== undefined) {
        // key 同时检查数据库当前状态，防止鉴权后被禁用或删除的令牌继续出站。
        const key = (await client.query('SELECT * FROM api_keys WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL FOR UPDATE', [input.keyId, input.userId])).rows[0];
        if (!key || key.status !== 1 || (Number(key.expired_time) !== -1 && Number(key.expired_time) < Math.floor(Date.now() / 1000))) throw new HttpException('API key unavailable', 401);
        if (!key.unlimited_quota && Number(key.remain_quota)<=0) throw new HttpException('API key unavailable',401);
        if (!key.unlimited_quota && Number(key.remain_quota) < input.amount) throw new HttpException('Insufficient API key quota for request budget', 402);
        tokenName=key.name;
        await client.query('UPDATE api_keys SET remain_quota=CASE WHEN unlimited_quota THEN remain_quota ELSE remain_quota-$1 END,accessed_time=$2 WHERE id=$3', [input.amount, Math.floor(Date.now() / 1000), input.keyId]);
      }
      await client.query('UPDATE users SET quota=quota-$1 WHERE id=$2', [input.amount, input.userId]);
      // requestId 只在提交预留时产生；数据库唯一约束防止同请求重复入账。
      const requestId = taskRequestId??randomUUID();
      // logIdentity仅在reserved阶段暂存usage；首次结束同事务转入日志两列，不提前制造占位日志。
      const logIdentity=admitted??copyLogIdentity({source_username:user.username,source_token_name:tokenName});
      await client.query("INSERT INTO billing_ledger(request_id,user_id,key_id,channel_id,model_name,state,reserved,input_rate,output_rate,is_stream,price_snapshot,group_name,usage) VALUES($1,$2,$3,$4,$5,'reserved',$6,$7,$8,$9,$10::jsonb,$11,$12::jsonb)", [requestId, input.userId, input.keyId ?? null, input.channelId, input.model, input.amount, inputRate, outputRate, input.stream, snapshot?JSON.stringify(snapshot):null, groupName,JSON.stringify({log_identity:logIdentity})]);
      return { requestId };
    };
    return this.transaction(suppliedClient,work);
  }

  /** @param client 宿主传入的同一QueryRunner事务。 @param work 资金与宿主写操作。 @returns 不嵌套开事务的结果。 */
  private transaction<T>(client:SqlTransaction|undefined,work:(transaction:SqlTransaction)=>Promise<T>):Promise<T>{
    if(!client)return this.database.transaction(work);
    if(!client.manager.queryRunner?.isTransactionActive||client.manager.dataSource!==this.database.dataSource)throw new BadRequestException('Task billing requires an active transaction from the gateway database');
    return work(client);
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
    return this.finalizeRecord(requestId,outcome,usage,elapsedMs,false);
  }

  /**
   * 在job终态事务中结算固定任务费用/u()实际事实；失败退款，未知保留资金。
   * @param requestId reserveTask返回的稳定UUID。
   * @param outcome 宿主确认success/failure；发送后结果未知必须uncertain。
   * @param facts 完成钩子的可信事实，按次或无完成钩子可省略；未知字符串不会保存。
   * @param elapsedMs 真实任务耗时毫秒，默认0不推断TTFT或token。
   * @param client 宿主活动事务，省略自行事务；此函数不提交job写入。
   * @returns 幂等账本终态；超界/缺事实pending，不虚假退额。
   */
  async finalizeTask(requestId:string,outcome:'success'|'failure'|'uncertain',facts:Record<string,unknown>|undefined,elapsedMs=0,client?:SqlTransaction):Promise<{state:string;quota:number}>{
    return this.finalizeRecord(requestId,outcome,facts,elapsedMs,true,client);
  }

  /**
   * 仅由可信任务宿主使用权威厂商终态修复pending资金，不重发提交、不修改原价格。
   * @param requestId 原task reservation的UUID。
   * @param outcome 可靠终态success/failure，不能从客户端或失败HTTP猜测。
   * @param facts 同一固定版本完成钩子验证过的事实，按次可省略。
   * @param elapsedMs 宿主实测总耗时，单位毫秒。
   * @param evidence 宿主验证同job/已保存厂商ID/完整2xx响应后创建的审计证据。
   * @param client 同一job终态活动事务，省略由Billing开事务。
   * @returns 原账本及既有日志的原子修复结果；冲突终态409，异常用量/余额继续pending。
   */
  async reconcileTask(requestId:string,outcome:'success'|'failure',facts:Record<string,unknown>|undefined,elapsedMs:number,evidence:TaskTerminalEvidence,client?:SqlTransaction):Promise<{state:string;quota:number}>{
    if(!['success','failure'].includes(outcome)||!evidence||evidence.kind!=='provider-terminal'||evidence.terminalStatus!==(outcome==='success'?'SUCCESS':'FAILURE')||!Number.isInteger(evidence.httpStatus)||evidence.httpStatus<200||evidence.httpStatus>299||!Number.isSafeInteger(evidence.observedAt)||evidence.observedAt<0)throw new BadRequestException('Trusted provider terminal evidence is required');
    for(const hash of [evidence.sourceHash,evidence.providerTaskIdHash,evidence.responseHash])if(typeof hash!=='string'||!/^[a-f0-9]{64}$/u.test(hash))throw new BadRequestException('Invalid task terminal evidence hash');
    for(const pin of [evidence.pluginKey,evidence.pluginVersion])if(typeof pin!=='string'||!pin||pin.length>256)throw new BadRequestException('Invalid task terminal evidence pin');
    // cleanEvidence逐字段复制，未知raw taskID/正文/凭证即使被内部误传也不会保存。
    const cleanEvidence:TaskTerminalEvidence={kind:'provider-terminal',pluginKey:evidence.pluginKey,pluginVersion:evidence.pluginVersion,sourceHash:evidence.sourceHash,providerTaskIdHash:evidence.providerTaskIdHash,responseHash:evidence.responseHash,terminalStatus:evidence.terminalStatus,httpStatus:evidence.httpStatus,observedAt:evidence.observedAt};
    return this.finalizeRecord(requestId,outcome,facts,elapsedMs,true,client,cleanEvidence);
  }

  /** @param requestId 唯一预留。 @param outcome 已确认业务结果。 @param usage 文本用量或任务候选事实。 @param elapsedMs 实耗毫秒。 @param taskMode true走任务尺度，false走文本。 @param suppliedClient 可选宿主事务。 @returns 唯一资金更新及日志。 */
  private async finalizeRecord(requestId:string,outcome:'success'|'failure'|'uncertain',usage:unknown,elapsedMs:number,taskMode:boolean,suppliedClient?:SqlTransaction,evidence?:TaskTerminalEvidence):Promise<{state:string;quota:number}>{
    const work=async(client:SqlTransaction):Promise<{state:string;quota:number}>=>{
      // entry 为当前账务流水，先锁定它使多个结束路径只能结算一次。
      const entry = (await client.query('SELECT * FROM billing_ledger WHERE request_id=$1 FOR UPDATE', [requestId])).rows[0];
      if (!entry) throw new Error('Unknown billing reservation');
      if(((entry.price_snapshot as PriceSnapshot|null)?.kind==='task')!==taskMode)throw new BadRequestException('Text and task billing snapshots cannot be mixed');
      // evidence只信任宿主业务断言；这里再次核对不可变pin，不把类型当密码学证明。
      let reconciliationLog:Record<string,unknown>|undefined;
      if(evidence){
        const task=(entry.price_snapshot as TaskPriceSnapshot).task;
        if(evidence.pluginKey!==task.pluginKey||evidence.pluginVersion!==task.pluginVersion||evidence.sourceHash!==task.sourceHash)throw new BadRequestException('Task terminal evidence does not match the original source pin');
        const previous=(entry.usage as {terminal_evidence?:TaskTerminalEvidence}|null)?.terminal_evidence;
        if(previous&&(previous.terminalStatus!==evidence.terminalStatus||previous.providerTaskIdHash!==evidence.providerTaskIdHash))throw new ConflictException('Task already has conflicting authoritative terminal evidence');
      }
      if(entry.state==='settled'||entry.state==='refunded'){
        if(taskMode&&outcome!=='uncertain'&&entry.state!==(outcome==='success'?'settled':'refunded'))throw new ConflictException('Task billing already finalized with a different terminal outcome');
        return{state:String(entry.state),quota:Number(entry.quota)};
      }
      if(evidence){
        if(entry.state!=='pending')throw new ConflictException('Task reconciliation requires the original pending reservation');
        reconciliationLog=(await client.query('SELECT * FROM usage_logs WHERE request_id=$1 FOR UPDATE',[requestId])).rows[0];
        if(!reconciliationLog)throw new ConflictException('Task reconciliation requires the original pending log');
        if(reconciliationLog.type!==5||Number(reconciliationLog.quota)!==0)throw new ConflictException('Task pending log does not match the held reservation');
      }else if(entry.state!=='reserved')return{state:String(entry.state),quota:Number(entry.quota)};
      // meteredUsage只在完整有界元数据通过后赋值；坏价格/用量必须保留预算而非退零。
      let meteredUsage:PricingUsage|undefined,taskFacts:TaskUsageFacts|undefined,charge=0,priceDetails:Record<string,unknown>={},validPrice=false;
      try{
        if(taskMode){
          const task=entry.price_snapshot as TaskPriceSnapshot;
          // 超界事实也保留经过Schema清洗的证据，坏字符串/凭证不落盘。
          taskFacts={...validatedTaskFacts(task.task.usageSchema,task.task.submissionFacts),...(usage===undefined?{}:validatedTaskFacts(task.task.usageSchema,usage))};
          const priced=chargeTaskPrice(task,usage);charge=priced.quota;priceDetails=priced.details;taskFacts=priced.facts;validPrice=Number.isSafeInteger(charge)&&charge>=0;
        }else if(usage!==undefined)meteredUsage=validatedUsage(usage);
        if(!taskMode&&meteredUsage){
          if(entry.price_snapshot){
            const priced=chargePrice(entry.price_snapshot as PriceSnapshot,meteredUsage);charge=priced.quota;priceDetails=priced.details;
          }else charge=meteredUsage.prompt_tokens*Number(entry.input_rate)+meteredUsage.completion_tokens*Number(entry.output_rate);
          validPrice=Number.isSafeInteger(charge)&&charge>=0;
        }
      }catch{/* 不记录原用量/价格异常细节；终态pending与冻结快照可供管理员对账。 */}
      // state 为终态，pending 保留整笔预算等待人工按上游账单对账。
      let state = outcome === 'failure' ? 'refunded' : outcome === 'success' && (taskMode||meteredUsage) && validPrice && charge <= Number(entry.reserved) ? 'settled' : 'pending';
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
        if (!Number.isSafeInteger(totals[0]) || totals[0]! < -Number.MAX_SAFE_INTEGER || !totals.slice(1).every((value) => Number.isSafeInteger(value) && value >= 0)) {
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
      // existingOther保留宿主已经记录的无关审计字段，财务字段由本次可信结果覆盖。
      let existingOther:Record<string,unknown>={};
      if(reconciliationLog){try{const parsed:unknown=JSON.parse(String(reconciliationLog.other));if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))existingOther=parsed as Record<string,unknown>;}catch{/* 损坏展示元数据不改变冻结价格或退款依据。 */}}
      const other={...existingOther,...priceDetails,...(taskMode?{is_task:true,usage_facts:taskFacts??null}:{}),...(evidence?{task_reconciliation:evidence}:{}),usage:meteredUsage??null,...(price?{model_ratio:Number(price.modelRatio),completion_ratio:Number(price.completionRatio),cache_ratio:Number(price.cacheRatio),cache_creation_ratio:Number(price.createCacheRatio),group_ratio:Number(price.groupRatio),model_price:price.modelPrice===undefined?undefined:Number(price.modelPrice),use_price:price.mode==='fixed',billing_mode:price.mode==='expression'?'tiered_expr':price.mode==='legacy'?'legacy':'ratio',price_version:price.configuredVersion}:{billing_mode:'legacy'}),cache_tokens:meteredUsage?.cache_read_input_tokens??meteredUsage?.prompt_tokens_details?.cached_tokens??0,cache_creation_tokens:meteredUsage?.cache_creation_input_tokens??Math.max(meteredUsage?.prompt_tokens_details?.cache_creation_tokens??0,meteredUsage?.prompt_tokens_details?.cache_write_tokens??0,meteredUsage?.prompt_tokens_details?.cached_creation_tokens??0,meteredUsage?.prompt_tokens_details?.cache_creation_input_tokens??0),cache_creation_5m_tokens:meteredUsage?.cache_creation?.ephemeral_5m_input_tokens??meteredUsage?.claude_cache_creation_5_m_tokens??0,cache_creation_1h_tokens:meteredUsage?.cache_creation?.ephemeral_1h_input_tokens??meteredUsage?.claude_cache_creation_1_h_tokens??0};
      const ledgerUsage=taskMode?taskFacts||evidence?{kind:'task',facts:taskFacts??null,...(evidence?{terminal_evidence:evidence}:{})}:null:meteredUsage??null;
      // frozen仅存在于新reserved账本；首次INSERT后名字由日志持久保存，后续pending/reconcile不覆盖。
      const frozen=(entry.usage as {log_identity?:unknown}|null)?.log_identity,logIdentity=frozen===undefined?undefined:copyLogIdentity(frozen);
      await client.query('UPDATE billing_ledger SET state=$1,quota=$2,finalized_at=now(),usage=$4::jsonb WHERE request_id=$3', [state, charge, requestId, ledgerUsage?JSON.stringify(ledgerUsage):null]);
      // logParams在首次终结INSERT、可信对账UPDATE间共用，原id/created_at/性能采样保持不变。
      const logParams=[requestId, entry.user_id, entry.key_id, entry.channel_id, entry.model_name, state === 'settled' ? 2 : 5, charge, meteredUsage?.prompt_tokens??0, meteredUsage?.completion_tokens??0, Number.isFinite(elapsedMs)?Math.max(0, elapsedMs) / 1000:0, entry.is_stream, state === 'pending' ? pendingReason : state === 'refunded' ? 'Upstream request failed; reservation refunded' : '',entry.group_name,JSON.stringify(other)];
      if(evidence)await client.query('UPDATE usage_logs SET user_id=$2,token_id=$3,channel=$4,model_name=$5,type=$6,quota=$7,prompt_tokens=$8,completion_tokens=$9,use_time=$10,is_stream=$11,content=$12,group_name=$13,other=$14 WHERE request_id=$1',logParams);
      else await client.query('INSERT INTO usage_logs(request_id,user_id,token_id,channel,model_name,type,quota,prompt_tokens,completion_tokens,use_time,is_stream,content,group_name,other,source_username,source_token_name) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)',[...logParams,logIdentity?.source_username??'',logIdentity?.source_token_name??'']);
      return { state, quota: charge };
    };
    return this.transaction(suppliedClient,work);
  }
}
