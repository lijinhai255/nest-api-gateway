import { EntitySchema } from 'typeorm';
import { bigintColumn } from '../../infrastructure/database/entities/scalars.js';

/** nap_ 长期凭证映射；只存不可逆摘要，SQL 迁移保持 schema 唯一来源。 */
export const AccessTokenEntity = new EntitySchema<Record<string, unknown>>({ name: 'UserAccessToken', tableName: 'user_access_tokens', columns: {
  /** 安全整数主键与 owner，由服务器赋值。 */
  id: bigintColumn({ primary: true, generated: 'increment' }), user_id: bigintColumn(),
  /** 用户名称、摘要与末四位提示；摘要不参与默认 ORM 查询。 */
  name: { type: 'varchar', length: 64 }, token_hash: { type: 'varchar', length: 64, unique: true, select: false }, token_hint: { type: 'varchar', length: 8 },
  /** resource:action 集合与 Unix 秒到期；0 表示永久。 */
  scopes: { type: 'jsonb' }, expires_at: bigintColumn({ default: 0 }),
  /** 最近使用元数据与创建 Unix 秒，不相信客户端提供值。 */
  last_used_at: bigintColumn({ default: 0 }), last_used_ip: { type: 'varchar', length: 64, default: '' }, created_at: bigintColumn(),
}, relations: { user: { type: 'many-to-one', target: 'GatewayUser', joinColumn: { name: 'user_id' }, nullable: false, cascade: false } } });
