import { EntitySchema } from 'typeorm';
import { bigintColumn } from '../../infrastructure/database/entities/scalars.js';

/** 创建金融收据元数据；根模块显式注册后可供Repository使用，迁移不补发历史额度。 */
export const AccountCreationReceiptEntity = new EntitySchema<Record<string, unknown>>({
  name: 'AccountCreationReceipt', tableName: 'account_creation_receipts', columns: {
    /** 内部创建幂等UUID。 */ id: { type: 'uuid', primary: true },
    /** 每个真实新用户最多一份创建收据。 */ new_user_id: bigintColumn({ unique: true }),
    /** 密码/管理员/OAuth/WeChat创建来源。 */ entrypoint: { type: 'text' },
    /** 匿名system_policy为NULL，不假冒Root。 */ actor_id: bigintColumn({ nullable: true }),
    /** 无邀请人时NULL；不是客户端任意owner。 */ inviter_id: bigintColumn({ nullable: true }),
    /** 冻结原始非秘密金额与gate配置。 */ policy: { type: 'jsonb' },
    /** 密码注册默认Key的一次性关联；未启用或其它创建入口为NULL。 */ default_key_id: bigintColumn({ nullable: true, unique: true }),
    /** 同一金融事务创建时间。 */ created_at: { type: 'timestamptz', default: () => 'now()' },
  },
  relations: {
    /** 用户仅软删，收据永不随账号级联删除。 */ newUser: { type: 'one-to-one', target: 'GatewayUser', joinColumn: { name: 'new_user_id' }, nullable: false, onDelete: 'NO ACTION', cascade: false },
    /** 匿名system_policy没有真实操作者。 */ actor: { type: 'many-to-one', target: 'GatewayUser', joinColumn: { name: 'actor_id' }, nullable: true, onDelete: 'NO ACTION', cascade: false },
    /** 无有效邀请码时NULL，存在时保留原邀请人。 */ inviter: { type: 'many-to-one', target: 'GatewayUser', joinColumn: { name: 'inviter_id' }, nullable: true, onDelete: 'NO ACTION', cascade: false },
    /** 默认Key即使软删也不补发；只保留引用，不在收据保存凭证明文。 */ defaultKey: { type: 'one-to-one', target: 'GatewayApiKey', joinColumn: { name: 'default_key_id' }, nullable: true, onDelete: 'NO ACTION', cascade: false },
  },
});
