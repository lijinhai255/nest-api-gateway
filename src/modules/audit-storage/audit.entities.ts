import {EntitySchema} from 'typeorm';

/** 审计实体只注册结构；协议使用显式SQL other::text，不经ORM JSON解码/整行spread。 */
export interface AuditLogRow extends Record<string,unknown> {
  /** int64文本，审计历史不被JS安全整数限制静默舍入。 */ id:string;
  /** 独立事件标识，Go导入保留原值。 */ event_id:string;
  /** 历史owner，不建立users外键或级联。 */ user_id:string;
  /** 事件记录时名称，不能关联改名后的当前用户。 */ username:string;
  /** 入场冻结角色；0及其它未知值对非Root隐藏。 */ actor_role:number;
  /** 原Unix秒int64文本。 */ created_at:string;
  /** Go login/security/operation/access_token类别。 */ category:string;
  /** 稳定服务器动作，不是请求body。 */ action:string;
  /** PAT代际SHA256指纹，不含Bearer。 */ token_ref:string;
  /** 原session/access_token来源。 */ auth_method:string;
  /** 入口可信代理规则解析的IP。 */ ip:string;
  /** Go最多512 Unicode码点的顶层UA。 */ user_agent:string;
  /** HTTP方法。 */ method:string;
  /** 服务器路由模板，禁止raw URL/query。 */ route:string;
  /** 实际HTTP状态，不由客户端success声明覆盖。 */ status:number;
  /** 业务结果，与HTTP200可同时为false。 */ success:boolean;
  /** 服务器请求标识，和event_id不同。 */ request_id:string;
  /** Go英文兜底内容，仍为纯文本。 */ content:string;
  /** 默认ORM不选，防止JSON数字被pg自动解析为float64。 */ other?:unknown;
  /** 私有来源指纹，不作为公开DTO字段。 */ source_fingerprint?:string|null;
  /** 私有原归档顺序，非业务ID。 */ source_ordinal?:number|null;
}

/** AuditLogEntity不关联users/usage/ledger，避免删账号或清usage损伤审计历史。 */
export const AuditLogEntity=new EntitySchema<AuditLogRow>({name:'GoAuditLog',tableName:'audit_logs',columns:{
  // int64保留数据库文本；协议投影在Node24用原始JSON数值返回。
  id:{type:'bigint',primary:true,generated:'increment'},event_id:{type:'varchar',length:64,unique:true},user_id:{type:'bigint',default:0},username:{type:'varchar',length:64,default:''},actor_role:{type:'integer',default:0},created_at:{type:'bigint',default:()=> 'floor(extract(epoch FROM clock_timestamp()))'},
  // 以下是Go显式公开标量，不含原body/凭证或私有来源元数据。
  category:{type:'varchar',length:24,default:''},action:{type:'varchar',length:128,default:''},token_ref:{type:'varchar',length:64,default:''},auth_method:{type:'varchar',length:24,default:''},ip:{type:'varchar',length:64,default:''},user_agent:{type:'varchar',length:512,default:''},method:{type:'varchar',length:16,default:''},route:{type:'varchar',length:255,default:''},status:{type:'integer',default:0},success:{type:'boolean',default:false},request_id:{type:'varchar',length:64,default:''},content:{type:'text',default:''},
  // other必须显式取原JSON文本；来源字段也不随Repository普通读取逃逸。
  other:{type:'json',default:()=>"'{}'::json",select:false},source_fingerprint:{type:'text',nullable:true,select:false},source_ordinal:{type:'integer',nullable:true,select:false},
},relations:{
  /** 来源收据保留不可变归属，不级联删除历史事件；新Nest事件为NULL。 */ sourceReceipt:{type:'many-to-one',target:'GoAuditImportReceipt',joinColumn:{name:'source_fingerprint',referencedColumnName:'fingerprint'},nullable:true,onDelete:'NO ACTION',cascade:false},
}});

/** Go审计选择性hydrate收据；不保存原行/秘密，失败整笔回滚。 */
export const AuditImportReceiptEntity=new EntitySchema<Record<string,unknown>>({name:'GoAuditImportReceipt',tableName:'go_audit_import_receipts',columns:{
  /** 已验证的原完整快照指纹。 */ fingerprint:{type:'text',primary:true},
  /** 实际应保留的来源审计数量，使用int64文本。 */ source_count:{type:'bigint'},
  /** 按ordinal及原始已认证行生成的摘要，不公开各行值或摘要列表。 */ source_digest:{type:'text'},
  /** 本次hydrate事务时间，不能覆盖Go created_at。 */ imported_at:{type:'timestamptz',default:()=> 'now()'},
},relations:{
  /** 原快照收据已落库后才能激活这批历史，不删除/重导已有业务数据。 */ sourceImport:{type:'many-to-one',target:'GoImport',joinColumn:{name:'fingerprint',referencedColumnName:'fingerprint'},nullable:false,onDelete:'NO ACTION',cascade:false},
}});
