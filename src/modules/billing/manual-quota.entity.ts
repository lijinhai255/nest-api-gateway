import { EntitySchema } from 'typeorm';
import { bigintColumn } from '../../infrastructure/database/entities/scalars.js';

/** 人工资金强原子journal，独立于后提交的展示日志。 */
export const ManualQuotaAdjustmentEntity = new EntitySchema<Record<string,unknown>>({
  name:'ManualQuotaAdjustment',tableName:'manual_quota_adjustments',columns:{
    /** 服务器内部一次资金操作。 */ id:{type:'uuid',primary:true},
    /** 真实目标与管理员。 */ user_id:bigintColumn(),actor_id:bigintColumn(),
    /** Go操作模式及有符号原始金额。 */ mode:{type:'text'},requested_value:bigintColumn(),balance_before:bigintColumn(),balance_after:bigintColumn(),
    /** 锁内安全显示身份。 */ username:{type:'text'},actor_username:{type:'text'},actor_role:{type:'integer'},
    /** 服务端trace及已验证认证方式。 */ request_id:{type:'text'},auth_method:{type:'text'},
    /** 实际journal提交时间。 */ created_at:{type:'timestamptz',default:()=> 'now()'},
  },relations:{
    /** 禁止财务记录随账号级联删除。 */ user:{type:'many-to-one',target:'GatewayUser',joinColumn:{name:'user_id'},onDelete:'NO ACTION',cascade:false},
    /** 管理员历史引用，不用于冒充当前授权。 */ actor:{type:'many-to-one',target:'GatewayUser',joinColumn:{name:'actor_id'},onDelete:'NO ACTION',cascade:false},
  },
});
