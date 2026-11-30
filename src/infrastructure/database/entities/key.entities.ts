import { EntitySchema } from 'typeorm';
import { bigintColumn } from './scalars.js';

/** ApiKeyRow 是数据库内部模型；所有 HTTP 出口仍通过所有者检查和密钥掩码。 */
export interface ApiKeyRow extends Record<string, unknown> {
  /** Key 安全整数主键。 */ id: number;
  /** 拥有者安全整数 ID。 */ user_id: number;
  /** 用户设置名称。 */ name: string;
  /** 凭证检索摘要，仅显式查询使用。 */ key_hash: string;
  /** 可授权揭示的 AES-GCM 密文。 */ key_ciphertext: string;
  /** 1 启用、2 禁用。 */ status: number;
  /** 剩余额度整数。 */ remain_quota: number;
  /** 历史使用额度。 */ used_quota: number;
  /** true 时不检查 Key 独立预算，仍检查用户余额。 */ unlimited_quota: boolean;
  /** -1 永久，否则 Unix 秒。 */ expired_time: number;
  /** 创建 Unix 秒。 */ created_time: number;
  /** 上次访问 Unix 秒。 */ accessed_time: number;
  /** 是否限制允许模型集合。 */ model_limits_enabled: boolean;
  /** 逗号分隔模型列表。 */ model_limits: string;
  /** 当前固定 default。 */ group_name: string;
}

/** ApiKeyEntity 仅 user 存在真实 FK，删除 Key 不会级联删除历史账务。 */
export const ApiKeyEntity = new EntitySchema<ApiKeyRow>({ name: 'GatewayApiKey', tableName: 'api_keys', columns: {
  id: bigintColumn({ primary: true, generated: 'increment' }), user_id: bigintColumn(), name: { type: 'varchar', length: 256 },
  key_hash: { type: 'text', unique: true, select: false }, key_ciphertext: { type: 'text' }, status: { type: 'integer', default: 1 },
  remain_quota: bigintColumn({ default: 0 }), used_quota: bigintColumn({ default: 0 }), unlimited_quota: { type: 'boolean', default: false },
  expired_time: bigintColumn({ default: -1 }), created_time: bigintColumn(), accessed_time: bigintColumn({ default: 0 }),
  model_limits_enabled: { type: 'boolean', default: false }, model_limits: { type: 'text', default: '' }, group_name: { type: 'text', default: 'default' },
}, relations: { user: { type: 'many-to-one', target: 'GatewayUser', joinColumn: { name: 'user_id' }, nullable: false, onDelete: 'CASCADE', cascade: false } } });
