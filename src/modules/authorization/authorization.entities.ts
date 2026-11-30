import {EntitySchema} from 'typeorm';
import {bigintColumn} from '../../infrastructure/database/entities/scalars.js';

/** U0原始策略行；实体尚未接Root index，不与用户/金融记录级联删除。 */
export const AuthorizationPolicyEntity=new EntitySchema<Record<string,unknown>>({name:'AuthorizationPolicy',tableName:'authorization_policy_rules',columns:{
  /** 本库规则主键，不冒充原Go行ID。 */ id:bigintColumn({primary:true,generated:'increment'}),
  /** 原ptype；只有p执行，其它保留。 */ ptype:{type:'text',default:'p'},
  /** user:<id>或role:<key>，未知subject不授予当前用户。 */ subject:{type:'text',default:''},
  /** 原resource/action；未知项保留但不执行。 */ resource:{type:'text',default:''},action:{type:'text',default:''},
  /** allow/deny/旧空串，空串解释allow。 */ effect:{type:'text',default:''},
  /** 旧v4/v5原样保留；不支持scope运行时按deny。 */ legacy_scope:{type:'text',default:''},legacy_extra:{type:'text',default:''},
  /** 来源ordinal；新规则/seed为null。 */ source_ordinal:{type:'integer',nullable:true},
}});
