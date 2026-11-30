import { EntitySchema } from 'typeorm';
import { bigintColumn } from './scalars.js';

/** ApiKeyRow 是数据库内部模型；所有 HTTP 出口仍通过所有者检查和密钥掩码。 */
export interface ApiKeyRow extends Record<string, unknown> {
  /** Key 安全整数主键。 */ id: number;
  /** 拥有者安全整数 ID。 */ user_id: number;
  /** 用户设置名称。 */ name: string;
  /** 凭证检索摘要，仅显式查询使用；只有030已销毁私有财务行可为null。 */ key_hash: string | null;
  /** 可授权揭示的AES-GCM密文；已销毁行真正清NULL，不能恢复或经公开查询获取。 */ key_ciphertext: string | null;
  /** 1 启用、2 禁用；来源还保留 3 过期、4 预算耗尽。 */ status: number;
  /** 剩余额度整数。 */ remain_quota: number;
  /** 历史使用额度。 */ used_quota: number;
  /** true 时不检查 Key 独立预算，仍检查用户余额。 */ unlimited_quota: boolean;
  /** -1 永久，否则 Unix 秒。 */ expired_time: number;
  /** 创建 Unix 秒。 */ created_time: number;
  /** 上次访问 Unix 秒。 */ accessed_time: number;
  /** 是否限制允许模型集合。 */ model_limits_enabled: boolean;
  /** 逗号分隔模型列表。 */ model_limits: string;
  /** 软删除时刻，默认 Repository 不返回该行。 */ deleted_at: Date | null;
  /** 凭证已销毁的私有时刻；保留原金融ID/额度，默认不选出且不进入HTTP。 */ purged_at: Date | null;
  /** 来源 IP 限制，非空时在尚未实现前拒绝调用。 */ allow_ips: string;
  /** 来源默认模型元数据，不自动补齐公开请求的空 model。 */ default_model: string;
  /** 来源 Auto 分组 JSON 文本，空串代表继承；Auto 路由待迁移。 */ auto_groups: string;
  /** 来源跨组重试标志，当前不实现 Auto 重试。 */ cross_group_retry: boolean;
  /** 来源余额查询许可元数据，接口能力另行实现。 */ allow_user_quota_query: boolean;
  /** 显式来源分组；空串表示继承用户分组。 */ group_name: string;
}

/** ApiKeyEntity 仅 user 存在真实 FK，删除 Key 不会级联删除历史账务。 */
export const ApiKeyEntity = new EntitySchema<ApiKeyRow>({ name: 'GatewayApiKey', tableName: 'api_keys', columns: {
  id: bigintColumn({ primary: true, generated: 'increment' }), user_id: bigintColumn(), name: { type: 'varchar', length: 256 },
  key_hash: { type: 'text', unique: true, select: false, nullable: true }, key_ciphertext: { type: 'text', nullable: true }, status: { type: 'integer', default: 1 },
  remain_quota: bigintColumn({ default: 0 }), used_quota: bigintColumn({ default: 0 }), unlimited_quota: { type: 'boolean', default: false },
  expired_time: bigintColumn({ default: -1 }), created_time: bigintColumn(), accessed_time: bigintColumn({ default: 0 }),
  model_limits_enabled: { type: 'boolean', default: false }, model_limits: { type: 'text', default: '' }, group_name: { type: 'text', default: 'default' },
  deleted_at: { type: 'timestamptz', nullable: true, deleteDate: true }, purged_at: { type: 'timestamptz', nullable: true, select: false }, allow_ips: { type: 'text', default: '' }, default_model: { type: 'text', default: '' }, auto_groups: { type: 'text', default: '' }, cross_group_retry: { type: 'boolean', default: false }, allow_user_quota_query: { type: 'boolean', default: false },
}, relations: { user: { type: 'many-to-one', target: 'GatewayUser', joinColumn: { name: 'user_id' }, nullable: false, onDelete: 'CASCADE', cascade: false } } });
