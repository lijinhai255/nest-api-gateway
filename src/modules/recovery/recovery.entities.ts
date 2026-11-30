import { EntitySchema } from 'typeorm';
import { bigintColumn } from '../../infrastructure/database/entities/scalars.js';

/** 验证码用途+规范邮箱唯一，保存加主密钥的HMAC；找回密码同时固定原账号与认证版本。 */
export const AccountVerificationEntity = new EntitySchema<Record<string, unknown>>({ name: 'AccountVerification', tableName: 'account_verifications', columns: {
 /** purpose/email是复合主键，同用途新邮件替换旧码，但发送失败只撤销自己那代。 */
 purpose: { type: 'text', primary: true }, email: { type: 'varchar', length: 320, primary: true }, code_hash: { type: 'varchar', length: 64, select: false },
 /** 匿名邮箱验证没有owner；password_reset固定原user及版本，避免邮箱换主后旧链接生效。 */
 user_id: bigintColumn({ nullable: true }), user_auth_version: bigintColumn({ nullable: true }),
 /** 10分钟有效期、单次消费及创建时间均为服务器时钟，客户端不能指定。 */
 expires_at: { type: 'timestamptz' }, consumed_at: { type: 'timestamptz', nullable: true }, created_at: { type: 'timestamptz', default: () => 'now()' },
}, relations: { user: { type: 'many-to-one', target: 'GatewayUser', joinColumn: { name: 'user_id' }, nullable: true, cascade: false } } });
