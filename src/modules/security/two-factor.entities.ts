import { EntitySchema } from 'typeorm';
import { bigintColumn } from '../../infrastructure/database/entities/scalars.js';

/** TOTP凭证实体：明文秘密不被ORM保存，普通查询也不默认选出密文。 */
export const TwoFactorEntity = new EntitySchema<Record<string, unknown>>({ name: 'TwoFactor', tableName: 'two_fas', columns: {
  /** 自增安全主键、唯一owner和加密TOTP凭证。 */
  id: bigintColumn({ primary: true, generated: 'increment' }), user_id: bigintColumn({ unique: true }), secret_ciphertext: { type: 'text', select: false },
  /** 激活、失败计数和五分钟锁定；last_used_at只在成功校验后更新。 */
  is_enabled: { type: 'boolean', default: false }, failed_attempts: { type: 'integer', default: 0 }, locked_until: { type: 'timestamptz', nullable: true }, last_used_at: { type: 'timestamptz', nullable: true },
  /** 来源兼容创建、变更和软删除元数据。 */
  created_at: { type: 'timestamptz', default: () => 'now()' }, updated_at: { type: 'timestamptz', default: () => 'now()' }, deleted_at: { type: 'timestamptz', nullable: true, deleteDate: true },
}, relations: { user: { type: 'many-to-one', target: 'GatewayUser', joinColumn: { name: 'user_id' }, nullable: false, cascade: false } } });

/** 恢复码实体：仅hash可持久化，is_used在行锁内单次更新。 */
export const TwoFactorBackupCodeEntity = new EntitySchema<Record<string, unknown>>({ name: 'TwoFactorBackupCode', tableName: 'two_fa_backup_codes', columns: {
  /** 安全主键、所属用户及bcrypt派生值。 */
  id: bigintColumn({ primary: true, generated: 'increment' }), user_id: bigintColumn(), code_hash: { type: 'varchar', length: 60, select: false },
  /** 消费状态和时间；软删除标记用于来源元数据保留。 */
  is_used: { type: 'boolean', default: false }, used_at: { type: 'timestamptz', nullable: true }, created_at: { type: 'timestamptz', default: () => 'now()' }, deleted_at: { type: 'timestamptz', nullable: true, deleteDate: true },
}, relations: { user: { type: 'many-to-one', target: 'GatewayUser', joinColumn: { name: 'user_id' }, nullable: false, cascade: false } } });

/** 匿名登录/actor绑定enrollment flow；token明文和payload明文都不进入存储。 */
export const AuthFlowEntity = new EntitySchema<Record<string, unknown>>({ name: 'AuthFlow', tableName: 'auth_flows', columns: {
  /** 主键、不可逆token索引和服务器固定用途。 */
  id: bigintColumn({ primary: true, generated: 'increment' }), token_hash: { type: 'varchar', length: 64, unique: true, select: false }, purpose: { type: 'text' },
  /** 当前用户及原actor/version；匿名登录flow两类actor均为空。 */
  user_id: bigintColumn(), session_id: { type: 'text', nullable: true }, access_token_id: bigintColumn({ nullable: true }), user_auth_version: bigintColumn(),
  /** 加密payload、五分钟到期和原子消费时刻。 */
  payload_ciphertext: { type: 'text', select: false }, expires_at: { type: 'timestamptz' }, consumed_at: { type: 'timestamptz', nullable: true }, created_at: { type: 'timestamptz', default: () => 'now()' },
}, relations: { user: { type: 'many-to-one', target: 'GatewayUser', joinColumn: { name: 'user_id' }, nullable: false, cascade: false } } });
