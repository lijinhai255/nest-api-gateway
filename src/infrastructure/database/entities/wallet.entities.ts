import {EntitySchema}from'typeorm';
import {bigintColumn}from'./scalars.js';

/** 原Go兑换码字段加密存储；creator/used_user保留可删除账号的历史编号，不级联。 */
export const RedemptionEntity=new EntitySchema<Record<string,unknown>>({name:'Redemption',tableName:'redemptions',columns:{
 /** 主键、发行人和名称用于管理列表。 */id:bigintColumn({primary:true,generated:'increment'}),user_id:bigintColumn({default:0}),name:{type:'text'},
 /** 散列仅查找，密文仅授权管理读取时解密。 */key_hash:{type:'text',unique:true},key_ciphertext:{type:'text'},
 /** 1启用/2停用/3已用；quota是安全整数额度单位。 */status:{type:'integer',default:1},quota:bigintColumn(),
 /** Unix秒；expiry0不过期，used_user0尚无使用者。 */created_time:bigintColumn(),redeemed_time:bigintColumn({default:0}),expired_time:bigintColumn({default:0}),used_user_id:bigintColumn({default:0}),
 /** 显式重新启用的兑换轮次和软删除时间，旧事件不会被覆盖。 */use_generation:bigintColumn({default:0}),deleted_at:{type:'timestamptz',nullable:true},
}});
/** 支付历史原字段，无支付密钥，不重放历史充值；Money保留NUMERIC原值。 */
export const WalletTopUpEntity=new EntitySchema<Record<string,unknown>>({name:'WalletTopUp',tableName:'top_ups',columns:{
 /** 来源主键、owner、订单美元数量与实付金额。 */id:bigintColumn({primary:true,generated:'increment'}),user_id:bigintColumn(),amount:bigintColumn({default:0}),money:{type:'numeric',default:0},
 /** 原订单号及来源支付通道，供owner/admin受限查询。 */trade_no:{type:'text',unique:true},payment_method:{type:'text',default:''},payment_provider:{type:'text',default:''},
 /** Unix秒和原Go订单状态；历史标记禁止触发真实支付或再充值。 */create_time:bigintColumn({default:0}),complete_time:bigintColumn({default:0}),status:{type:'text'},is_historical:{type:'boolean',default:false},
}});
/** 钱包资金审计，独立于模型预留，金额前后值在同一事务中固定。 */
export const WalletTransactionEntity=new EntitySchema<Record<string,unknown>>({name:'WalletTransaction',tableName:'wallet_transactions',columns:{
 /** 服务端UUID与真实owner/actor，不允许级联删除。 */id:{type:'uuid',primary:true},user_id:bigintColumn(),actor_id:bigintColumn({nullable:true}),
 /** user为真实用户操作；system_policy代表自动注册策略，不伪造管理员。 */actor_kind:{type:'text',default:'user'},
 /** 创建额度与推广奖励对应的原子幂等收据，旧钱包事件为NULL。 */creation_id:{type:'uuid',nullable:true},
 /** 兑换、推广转入或创建奖励；amount是本次对应资产的正额度增量。 */kind:{type:'text'},amount:bigintColumn(),
 /** 用户wallet变更前后为有符号安全整数；正credit可抵债，amount及推广资产仍非负。 */balance_before:bigintColumn(),balance_after:bigintColumn(),
 /** 推广转入专用前后值，兑换码事件为NULL。 */affiliate_before:bigintColumn({nullable:true}),affiliate_after:bigintColumn({nullable:true}),
 /** 邀请奖励累计额度和邀请人数前后值，其他钱包事件均为NULL。 */affiliate_history_before:bigintColumn({nullable:true}),affiliate_history_after:bigintColumn({nullable:true}),affiliate_count_before:bigintColumn({nullable:true}),affiliate_count_after:bigintColumn({nullable:true}),
 /** 兑换码和轮次；推广事件为NULL，同一轮次最多一笔资金交易。 */redemption_id:bigintColumn({nullable:true}),redemption_generation:bigintColumn({nullable:true}),created_at:{type:'timestamptz',default:()=> 'now()'},
},relations:{
 /** 资金owner对应真实账号；system_policy的actor为空，软删除不移除交易。 */user:{type:'many-to-one',target:'GatewayUser',joinColumn:{name:'user_id'},nullable:false,onDelete:'NO ACTION',cascade:false},actor:{type:'many-to-one',target:'GatewayUser',joinColumn:{name:'actor_id'},nullable:true,onDelete:'NO ACTION',cascade:false},
 /** 自动创建策略收据不级联删除；手动钱包事件无收据。 */creation:{type:'many-to-one',target:'AccountCreationReceipt',joinColumn:{name:'creation_id'},nullable:true,onDelete:'NO ACTION',cascade:false},
 /** 兑换码只软删除，历史交易保持关联。 */redemption:{type:'many-to-one',target:'Redemption',joinColumn:{name:'redemption_id'},nullable:true,onDelete:'NO ACTION',cascade:false},
}});
