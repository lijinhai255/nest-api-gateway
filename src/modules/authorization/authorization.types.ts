/** Go角色策略输入事实；必须来自已验证身份和锁内目标，不能信任HTTP角色字段。 */
export interface UserFacts {
  /** 当前账号真实主键。 */ id:number;
  /** Go系统角色0/1/10/100；纯策略不创建自定义角色。 */ role:number;
  /** 1为启用；其它状态不能作为管理员actor。 */ status:number;
  /** 非null表示软删；纯策略不会恢复账号。 */ deletedAt:string|null;
  /** 当前认证版本；凭证重验仍由Auth执行。 */ authVersion:number;
}
/** 用户动作逐项保留Root例外与严格删除区别；不含025资金动作。 */
export type UserAdminAction='list'|'search'|'detail'|'profile_update'|'create'|'enable'|'disable'|'promote'|'demote'|'soft_delete'|'hard_delete'|'factor_reset'|'binding_clear';
/** 纯动作的额外事实，只决定合同，不执行proof或写数据库。 */
export interface UserActionInput {
  /** 创建时的源请求角色；0的ORM默认行为留给创建宿主。 */ requestedRole?:number;
  /** true表示实际提交新密码，需要目标绑定proof。 */ passwordChanged?:boolean;
  /** true表示显式提交非null矩阵；空对象也需proof和Root。 */ matrixPresent?:boolean;
  /** 安全重置的具体factor；factor_reset时必填。 */ factor?:'passkey'|'twofa';
  /** 内置绑定类型，trim/lower后写入proof context。 */ bindingType?:string;
  /** 自定义OAuth provider正整数，与bindingType互斥。 */ providerId?:number;
}
/** 只有allowed=true的合同可交给宿主继续事务内重验；没有执行任何副作用。 */
export interface UserDecision {
  /** true只是纯策略允许，不等于actor凭证/数据库写入已验证。 */ allowed:boolean;
  /** 稳定内部分类，HTTP宿主负责Go信封/翻译。 */ reason:string;
  /** promote/demote结果；创建不猜测Go ORM对0的落库默认。 */ nextRole?:number;
  /** enable/disable结果，未表示auth_version已推进。 */ nextStatus?:1|2;
  /** 所需单次proof；纯策略既不签发也不消费。 */ proof?:{scope:string;context:Record<string,unknown>};
}
/** 动作名称仅由服务端目录决定，未知permission对非Root拒绝。 */
export interface Permission { /** 资源名，保留未知输入以明确拒绝。 */ resource:string; /** 资源动作。 */ action:string }
/** 当前catalog的完整有效矩阵，不包含底层策略行或秘密。 */
export type PermissionMatrix=Record<string,Record<string,boolean>>;
/** 写矩阵允许resource:null，按Go nil map清该resource overrides；整体null由宿主当省略。 */
export type PermissionUpdate=Record<string,Record<string,boolean>|null>;
/** Go Casbin原始事实投影；只执行ptype=p与当前subject匹配项。 */
export interface PolicyRow extends Permission {
  /** 非p行保留但不执行。 */ ptype:string;
  /** user:<id>或role:admin/root；其它subject不授予当前用户。 */ subject:string;
  /** 空串按Go旧allow，非法effect对p行拒绝。 */ effect:string;
  /** 空/all可执行；其它旧scope转为deny，不改原行。 */ legacyScope:string;
  /** 非空旧扩展同样转为deny。 */ legacyExtra:string;
  /** 来源行序号；新管理规则和缺省seed为null。 */ sourceOrdinal:number|null;
}
/** 每resource替换后真正需要存储的偏离baseline项，未含subject/密钥。 */
export interface OverridePolicy extends Permission { /** 显式allow或deny。 */ effect:'allow'|'deny' }
/** 目录动作的翻译键与声明baseline，不表示已接HTTP宿主。 */
export interface ActionDefinition { /** 动作标识。 */ action:string; /** 原Go标签键。 */ label_key:string; /** 原Go说明键。 */ description_key:string }
/** 纯声明catalog，无用户可写字段。 */
export interface ResourceDefinition { /** 资源标识。 */ resource:string; /** 原Go标签键。 */ label_key:string; /** 已知动作副本。 */ actions:ActionDefinition[] }
/** Go只声明root/admin两类角色；effective matrix仍需当前用户override。 */
export interface RoleDefinition { /** 固定role key。 */ key:string; /** 显示名。 */ name:string; /** 固定内置标志。 */ built_in:true; /** Root先行allow。 */ superuser:boolean; /** 目录声明baseline，不是用户实际授权。 */ grants:PermissionMatrix }

/** 仅同一活动事务可复核的规则写计划；不是权限凭证，不进入HTTP响应。 */
export interface UserPermissionWritePlan {
  /** 已由宿主校验的目标用户；用于固定参数化subject。 */ readonly userId:number;
  /** 完整目标subject原始规则的预期终态；保留未提交资源、未知资源及非p行。 */ readonly policies:readonly Readonly<PolicyRow>[];
}
