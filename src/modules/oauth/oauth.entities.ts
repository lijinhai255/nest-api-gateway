import { EntitySchema } from 'typeorm';
import { bigintColumn } from '../../infrastructure/database/entities/scalars.js';
/** OAuth匿名/会话仪式；只有索引hash和加密payload，无OAuth code/token。 */
export const OAuthFlowEntity = new EntitySchema<Record<string, unknown>>({ name: 'OAuthFlow', tableName: 'oauth_flows', columns: {
        /** 安全主键、不可逆state与固定provider/intent。 */
        id: bigintColumn({ primary: true, generated: 'increment' }), state_hash: { type: 'char', length: 64, unique: true, select: false }, provider: { type: 'text' }, intent: { type: 'text' },
        /** actor仪式原会话/认证版本，匿名login为空；nonce只服务于匿名浏览器绑定。 */
        user_id: bigintColumn({ nullable: true }), session_id: { type: 'text', nullable: true }, user_auth_version: bigintColumn({ nullable: true }), browser_nonce_hash: { type: 'char', length: 64, nullable: true, select: false },
        /** 授权上下文不明文保存；创建、到期与单次消费时刻。 */
        payload_ciphertext: { type: 'text', select: false }, expires_at: { type: 'timestamptz' }, consumed_at: { type: 'timestamptz', nullable: true }, created_at: { type: 'timestamptz', default: () => 'now()' },
    }, relations: { user: { type: 'many-to-one', target: 'GatewayUser', joinColumn: { name: 'user_id' }, nullable: true, cascade: false, onDelete: 'NO ACTION' }, session: { type: 'many-to-one', target: 'AuthSession', joinColumn: { name: 'session_id' }, nullable: true, cascade: false, onDelete: 'NO ACTION' } } });
/** 永久GitHub subject前瞻唯一约束，与users.github_id的兼容列同事务写入。 */
export const OAuthIdentityClaimEntity = new EntitySchema<Record<string, unknown>>({ name: 'OAuthIdentityClaim', tableName: 'oauth_identity_claims', columns: {
        /** provider+subject是永久身份主键，不能将大ID转Number。 */ provider: { type: 'text', primary: true }, subject: { type: 'text', primary: true },
        /** 一个provider对同一用户最多一个永久绑定，软删用户仍占用。 */ user_id: bigintColumn(), created_at: { type: 'timestamptz', default: () => 'now()' },
    }, uniques: [{ columns: ['provider', 'user_id'] }], relations: { user: { type: 'many-to-one', target: 'GatewayUser', joinColumn: { name: 'user_id' }, nullable: false, cascade: false, onDelete: 'NO ACTION' } } });
