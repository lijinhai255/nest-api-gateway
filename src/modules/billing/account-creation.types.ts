/** 仅账户创建宿主可选的来源；登录、绑定、历史导入及Root setup不得调用本合同。 */
export type AccountCreationEntrypoint = 'password_signup' | 'admin_create' | 'oauth_create' | 'wechat_create';

/** 设置锁内读取并冻结的非秘密金融策略，所有金额单位为1/500000 USD。 */
export interface AccountCreationPolicy {
  /** 固定结构版本，用于持久收据兼容。 */ schema: 1;
  /** 三种额度/gate/显示配置的SHA256，不包含SMTP等无关秘密。 */ version: string;
  /** 新用户钱包基额，不受邀请gate限制。 */ quotaForNewUser: number;
  /** 有有效邀请与gate时给新用户的钱包增量。 */ quotaForInvitee: number;
  /** 有有效邀请与gate时给邀请人推广余额/历史的增量。 */ quotaForInviter: number;
  /** true仅表示confirmed=true且terms=v1；false不发两种邀请奖励。 */ paymentComplianceConfirmed: boolean;
  /** 原Go日志的额度显示模式；不参与金融算术。 */ displayType: 'USD' | 'CNY' | 'CUSTOM' | 'TOKENS';
  /** 原Go日志显示汇率；金额记账仍保持精确整数。 */ displayRate: number;
  /** 原Go日志显示符号，不用于SQL或HTML拼接。 */ displaySymbol: string;
}

/** 服务端编排传入的创建事实；无客户端金额、角色覆盖或默认Key请求。 */
export interface AccountCreationCreditInput {
  /** 宿主生成的稳定UUID，仅内部事务幂等使用。 */ creationId: string;
  /** 同一事务刚创建且quota0的真实用户。 */ userId: number;
  /** 内部固定入口；admin入口不接受邀请人。 */ entrypoint: AccountCreationEntrypoint;
  /** 仅admin_create传真实已鉴权操作者；匿名来源必须省略。 */ actorId?: number;
  /** 已查验未删除邀请人；0/省略为无邀请，停用仍按Go允许。 */ inviterId?: number;
}

/** 可重复返回的原创建收据；金额和策略不会随以后设置变化而重算。 */
export interface AccountCreationReceipt {
  /** 原宿主UUID。 */ creationId: string;
  /** 唯一已创建用户。 */ userId: number;
  /** 原入口。 */ entrypoint: AccountCreationEntrypoint;
  /** 原真实admin或null表示system_policy，不能伪造root。 */ actorId: number | null;
  /** 原未删除邀请人，缺省null。 */ inviterId: number | null;
  /** 原设置策略，不包含任何密钥。 */ policy: AccountCreationPolicy;
}
