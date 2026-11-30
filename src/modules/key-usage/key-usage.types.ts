/** 仅认证成功后的白名单Key视图；无密文、密码或完整用户对象。 */
export interface ReadOnlyKeyView {
 /** 真实Key与owner主键，仅内部日志筛选使用。 */ keyId:number;ownerId:number;
 /** Key显示名和独立预算，额度单位1/500000 USD。 */ name:string;remainQuota:number;usedQuota:number;unlimitedQuota:boolean;
 /** 原Unix秒期限与Go原CSV，不作管理表单trim。 */ expiredTime:number;modelLimits:string;modelLimitsEnabled:boolean;
 /** 只有Key真实允许时存在，wallet允许负，used仍非负。 */ userQuota?:{total_available:number;total_used:number};
 /** 二次usage controller协议检查，不含认证凭证。 */ authorization:{bearer:boolean;exact:boolean};
}
