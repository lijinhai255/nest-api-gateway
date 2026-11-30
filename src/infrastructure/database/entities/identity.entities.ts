import { EntitySchema } from 'typeorm';
import { bigintColumn } from './scalars.js';

/** users 实体，属性保留 SQL snake_case；HTTP 层仍使用白名单序列化。 */
export interface UserRow extends Record<string, unknown> {
  /** 用户安全整数主键。 */ id: number;
  /** 唯一登录名。 */ username: string;
  /** 前端显示名称。 */ display_name: string;
  /** scrypt 派生值，仅服务端使用。 */ password_hash: string;
  /** 1 普通、10 管理、100 root。 */ role: number;
  /** 1 启用、2 禁用。 */ status: number;
  /** 可用整数额度，500000 单位/USD。 */ quota: number;
  /** 历史消费额度。 */ used_quota: number;
  /** 历史成功请求次数。 */ request_count: number;
  /** SQL 分组名，HTTP 映射为 group。 */ group_name: string;
  /** 联系邮箱。 */ email: string;
  /** 管理员备注。 */ remark: string;
  /** 数据库创建时刻。 */ created_at: Date;
  /** 最近资料更新时间。 */ updated_at: Date;
}

/** UserEntity 映射既有 users，结构与约束仍由版本 SQL 唯一管理。 */
export const UserEntity = new EntitySchema<UserRow>({
  name: 'GatewayUser', tableName: 'users',
  columns: {
    id: bigintColumn({ primary: true, generated: 'increment' }),
    username: { type: 'varchar', length: 64, unique: true },
    display_name: { type: 'varchar', length: 128, default: '' },
    password_hash: { type: 'text', select: false },
    role: { type: 'integer', default: 1 }, status: { type: 'integer', default: 1 },
    quota: bigintColumn({ default: 0 }), used_quota: bigintColumn({ default: 0 }), request_count: bigintColumn({ default: 0 }),
    group_name: { type: 'text', default: 'default' }, email: { type: 'text', default: '' }, remark: { type: 'text', default: '' },
    created_at: { type: 'timestamptz', default: () => 'now()' }, updated_at: { type: 'timestamptz', default: () => 'now()' },
  },
});

/** SessionEntity 只映射既有服务器会话，不把凭证散列默认选入普通 ORM 查询。 */
export const SessionEntity = new EntitySchema<Record<string, unknown>>({
  name: 'AuthSession', tableName: 'auth_sessions',
  columns: {
    id: { type: 'text', primary: true }, user_id: bigintColumn(),
    access_hash: { type: 'text', unique: true, select: false }, refresh_hash: { type: 'text', unique: true, select: false },
    access_expires_at: { type: 'timestamptz' }, expires_at: { type: 'timestamptz' },
    created_at: { type: 'timestamptz', default: () => 'now()' }, last_active_at: { type: 'timestamptz', default: () => 'now()' },
    login_method: { type: 'text', default: 'password' }, ip: { type: 'text' }, user_agent: { type: 'text' }, revoked: { type: 'boolean', default: false },
  },
  // user 保留原 SQL 的用户删除级联，会话从不级联删除用户或账务。
  relations: { user: { type: 'many-to-one', target: 'GatewayUser', joinColumn: { name: 'user_id' }, nullable: false, onDelete: 'CASCADE', cascade: false } },
});

/** ProofEntity 的 user/session 对应真实 FK，proof 本身禁止经 ORM 默认查询读取。 */
export const ProofEntity = new EntitySchema<Record<string, unknown>>({
  name: 'AuthProof', tableName: 'auth_proofs',
  columns: {
    proof_hash: { type: 'text', primary: true, select: false }, user_id: bigintColumn(), session_id: { type: 'text' },
    scope: { type: 'text' }, context_json: { type: 'text' }, expires_at: { type: 'timestamptz' }, consumed_at: { type: 'timestamptz', nullable: true },
  },
  relations: {
    user: { type: 'many-to-one', target: 'GatewayUser', joinColumn: { name: 'user_id' }, nullable: false, onDelete: 'CASCADE', cascade: false },
    session: { type: 'many-to-one', target: 'AuthSession', joinColumn: { name: 'session_id' }, nullable: false, onDelete: 'CASCADE', cascade: false },
  },
});

/** ThrottleEntity 保存哈希节流桶及五分钟窗口，更新仍走原子 SQL。 */
export const ThrottleEntity = new EntitySchema<Record<string, unknown>>({ name: 'AuthThrottle', tableName: 'auth_throttles', columns: {
  bucket: { type: 'text', primary: true }, attempts: { type: 'integer' }, window_start: { type: 'timestamptz', default: () => 'now()' },
} });

/** SettingEntity 保存持久化设置 JSON，不与 Go/Python 共用数据库或设置表。 */
export const SettingEntity = new EntitySchema<Record<string, unknown>>({ name: 'GatewaySetting', tableName: 'gateway_settings', columns: { key: { type: 'text', primary: true }, value: { type: 'jsonb' } } });
