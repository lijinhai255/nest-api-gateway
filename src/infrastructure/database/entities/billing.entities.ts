import { EntitySchema } from 'typeorm';
import { bigintColumn } from './scalars.js';

/** ModelPriceEntity 只表示显式网关整数费率，不冒充厂商报价。 */
export const ModelPriceEntity = new EntitySchema<Record<string, unknown>>({ name: 'ModelPrice', tableName: 'model_prices', columns: {
  model_name: { type: 'text', primary: true }, input_rate: { type: 'integer' }, output_rate: { type: 'integer' },
} });

/** LedgerEntity 保留用户真实 FK；key_id/channel_id 是可删除资源的历史引用，不能增加 FK 或 cascade。 */
export const LedgerEntity = new EntitySchema<Record<string, unknown>>({ name: 'BillingLedger', tableName: 'billing_ledger', columns: {
  id: bigintColumn({ primary: true, generated: 'increment' }), request_id: { type: 'uuid', unique: true }, user_id: bigintColumn(),
  key_id: bigintColumn({ nullable: true }), channel_id: bigintColumn(), model_name: { type: 'text' }, state: { type: 'text' },
  reserved: bigintColumn(), quota: bigintColumn({ default: 0 }), input_rate: { type: 'integer' }, output_rate: { type: 'integer' },
  /** 预留时冻结的Go十进制定价及上下文，不因后续配置更新改变在途结算。 */
  price_snapshot: { type: 'jsonb', nullable: true },
  /** 实际出站组与完整上游计数，供对账及后续分类计费使用。 */
  group_name: { type: 'text', default: 'default' }, usage: { type: 'jsonb', nullable: true },
  is_stream: { type: 'boolean' }, created_at: { type: 'timestamptz', default: () => 'now()' }, finalized_at: { type: 'timestamptz', nullable: true },
}, relations: { user: { type: 'many-to-one', target: 'GatewayUser', joinColumn: { name: 'user_id' }, nullable: false, onDelete: 'NO ACTION', cascade: false } } });

/** UsageLogEntity 只关联真实 users/ledger FK，不让渠道或 Key 删除带走日志。 */
export const UsageLogEntity = new EntitySchema<Record<string, unknown>>({ name: 'UsageLog', tableName: 'usage_logs', columns: {
  id: bigintColumn({ primary: true, generated: 'increment' }), request_id: { type: 'uuid', unique: true, nullable: true }, user_id: bigintColumn(),
  /** 非聊天钱包信用事件的独立引用；type1钱包及type4创建奖励允许，无虚构request/ledger。 */
  wallet_transaction_id: { type: 'uuid', nullable: true, unique: true },
  /** 人工调整展示日志关联真实journal；独立于聊天和钱包信用，只有type1允许。 */
  manual_adjustment_id: { type: 'uuid', nullable: true, unique: true },
  token_id: bigintColumn({ nullable: true }), channel: bigintColumn(), model_name: { type: 'text' }, type: { type: 'integer' }, quota: bigintColumn(),
  prompt_tokens: { type: 'integer' }, completion_tokens: { type: 'integer' }, use_time: { type: 'double precision' }, is_stream: { type: 'boolean' },
  content: { type: 'text', default: '' }, created_at: bigintColumn({ default: () => 'extract(epoch FROM now())::bigint' }),
  /** 性能字段来自Relay真实采集；NULL表示旧记录未观测。 */
  perf_outcome: { type: 'text', nullable: true }, ttft_ms: { type: 'integer', nullable: true }, generation_ms: { type: 'integer', nullable: true },
  /** 历史导入标记及原编号；历史没有Nest预留，不能伪造账务外键。 */
  is_historical: { type: 'boolean', default: false }, source_request_id: { type: 'text', default: '' }, upstream_request_id: { type: 'text', default: '' },
  /** 来源组、旧名称和客户端信息用于原版日志展示及筛选。 */
  group_name: { type: 'text', default: 'default' }, source_username: { type: 'text', default: '' }, source_token_name: { type: 'text', default: '' }, source_channel_name: { type: 'text', default: '' }, ip: { type: 'text', default: '' }, other: { type: 'text', default: '{}' },
}, relations: {
  user: { type: 'many-to-one', target: 'GatewayUser', joinColumn: { name: 'user_id' }, nullable: false, onDelete: 'NO ACTION', cascade: false },
  /** 钱包交易只能显式保留，删除用户/兑换码不能级联清除信用日志。 */
  walletTransaction: { type: 'one-to-one', target: 'WalletTransaction', joinColumn: { name: 'wallet_transaction_id' }, nullable: true, onDelete: 'NO ACTION', cascade: false },
  /** 手工journal不可因账号/日志变化级联删除，空ref保留旧消费/充值路径。 */
  manualAdjustment: { type: 'one-to-one', target: 'ManualQuotaAdjustment', joinColumn: { name: 'manual_adjustment_id' }, nullable: true, onDelete: 'NO ACTION', cascade: false },
  ledger: { type: 'one-to-one', target: 'BillingLedger', joinColumn: { name: 'request_id', referencedColumnName: 'request_id' }, nullable: true, onDelete: 'NO ACTION', cascade: false },
} });
