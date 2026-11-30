import {EntitySchema} from 'typeorm';
import {bigintColumn} from '../../infrastructure/database/entities/scalars.js';
/** 独立首次Root收据；根协调者显式加入唯一DataSource，不向旧Root补发资金。 */
export const RootBootstrapReceiptEntity=new EntitySchema<Record<string,unknown>>({name:'RootBootstrapReceipt',tableName:'root_bootstrap_receipts',columns:{
 /** 全库单例1，禁止第二轮bootstrap。 */id:{type:'smallint',primary:true,default:1},
 /** 真实Root引用，不能级联删除历史资金事实。 */user_id:bigintColumn({unique:true}),
 /** 固定100M正额度及初始0/结束100M，SQL约束负责守恒。 */amount:bigintColumn(),balance_before:bigintColumn(),balance_after:bigintColumn(),
 /** 首次资金事务的实际时间。 */created_at:{type:'timestamptz',default:()=> 'now()'},
},relations:{
 /** Root可软删/降权，收据仍保留，不为之后用户再次发放。 */user:{type:'one-to-one',target:'GatewayUser',joinColumn:{name:'user_id'},nullable:false,onDelete:'NO ACTION',cascade:false},
}});
