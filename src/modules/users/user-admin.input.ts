import type {PermissionUpdate} from '../authorization/authorization.types.js';

/** Go控制器的HTTP200业务拒绝；凭证401/403和真实SQL错误不经过此类。 */
export class UserAdministrationError extends Error {
  /** Go ApiErrorT的可翻译键；普通数据库/查无记录错误不伪造键。 */ readonly messageKey?: string;
  /** @param message 稳定公开业务文案。 @param translated 默认true对应ApiErrorT，false对应Go普通ApiError。 */
  constructor(message:string,translated=true){super(message);if(translated)this.messageKey=message;}
}

/** 已解码的管理资料，仅包含宿主会写的字段和敏感输入存在性。 */
export interface AdminUserForm {
  /** 更新目标；创建时为0，不接受客户端主键。 */ userId: number;
  /** TrimSpace后的非空Go登录名，最多20个Unicode码点。 */ username: string;
  /** 创建空串回用户名；更新空串明确清空。 */ displayName: string;
  /** 原请求角色；0创建归一为1，0更新表示不改角色。 */ role: number;
  /** 创建总为default；更新缺省/空/null均为Go map的空串。 */ group: string;
  /** 更新管理员备注；创建输入被cleanUser丢弃。 */ remark: string;
  /** 非空新密码必须经过原Auth proof流程，空串更新保持旧密码。 */ password: string;
  /** 只有非null显式矩阵为true；{}也需精确更新proof，nil沿来源隐式清理分支。 */ matrixPresent: boolean;
  /** 原矩阵的独立冻结副本；省略/null为undefined，resource:null保留，Go bool:null解false。 */ adminPermissions?:PermissionUpdate;
}

/** 参数化列表/搜索所需的安全参数，所有SQL列必须取服务端白名单。 */
export interface AdminUserQuery {
  /** 一基页码，非法/非正值安全回退1。 */ page: number;
  /** 每页正数，最大100，缺省10；兼容page_size/ps/size。 */ pageSize: number;
  /** 可安全传PG的非负偏移。 */ offset: number;
  /** 逻辑排序名，不是客户端SQL。 */ sortColumn: string;
  /** 标准SQL排序方向。 */ sortDirection: 'ASC'|'DESC';
  /** 来源LIKE字面值，保留用户通配符；列表无搜索时为空。 */ keyword: string;
  /** Go Atoi数字关键词的精确ID分支，不可精确表示时省略。 */ keywordId: number|undefined;
  /** 精确组筛选；列表无搜索时为空。 */ group: string;
  /** 语法有效的整数过滤，非系统角色也按该值筛选。 */ role: number|undefined;
  /** -1为仅软删，其它数值排除软删后按status筛选。 */ status: number|undefined;
}

/** Go User JSON中的字符串字段；即使业务忽略，也不能把非字符串当有效解码。 */
const goStrings=['username','password','original_password','display_name','email','github_id','discord_id','oidc_id','wechat_id','telegram_id','verification_code','group','aff_code','linux_do_id','setting','remark','stripe_customer'];
/** Go User JSON中的int/int64字段；不接受浮点、字符串或JS已失真的整数。 */
const goIntegers=['id','role','status','quota','used_quota','request_count','aff_count','aff_quota','aff_history_quota','inviter_id','created_at','last_login_at'];
/** 固定Go排序列，后续SQL层再次映射实际列名。 */
const sortNames=new Set(['id','username','quota','group','created_at','last_login_at']);

/** @param value JSON输入。 @returns 普通对象，否则Go业务错误；数组和null不能是User。 */
function formObject(value:unknown):Record<string,unknown>{
  if(!value||typeof value!=='object'||Array.isArray(value))throw new UserAdministrationError('Invalid parameters');
  return value as Record<string,unknown>;
}
/** @param body 已校验类型的User对象。 @param field 字段名。 @returns Go字符串零值，null/省略均为空串。 */
function text(body:Record<string,unknown>,field:string):string{return (body[field]??'') as string;}
/** @param value 字符串。 @param max 码点上限。 @returns 超界抛业务错误，不按UTF16长度误拒emoji。 */
function maxRunes(value:string,max:number):void{if([...value].length>max)throw new UserAdministrationError('Invalid input');}

/** @param input 外部用户名值。 @returns Go TrimSpace后的非空20码点名称，不限制ASCII/最少3字符。 @throws UserAdministrationError 类型/空值/长度不合法。 */
export function parseGoUsername(input:unknown):string{
  if(typeof input!=='string')throw new UserAdministrationError('Invalid parameters');
  const username=input.replace(/^\p{White_Space}+|\p{White_Space}+$/gu,'');
  if(!username)throw new UserAdministrationError('Invalid parameters');
  maxRunes(username,20);return username;
}

/**
 * 在任何异步派生/锁前固定Go User解码事实；未知JSON字段不成为写入字段。
 * @param input 外部请求JSON，不修改调用方对象。
 * @param mode 创建或更新；创建只保留cleanUser字段，更新使用Go EditWithTx的map空值。
 * @returns 独立标量快照；不返回或解析任何客户端财务写指令。
 * @throws UserAdministrationError 对应Go参数/结构校验HTTP200业务失败。
 */
export function parseAdminUserForm(input:unknown,mode:'create'|'update'):AdminUserForm{
  // body只用于同步读取；返回对象不保留客户端矩阵或其它可变引用。
  const body=formObject(input);
  for(const field of goStrings)if(body[field]!==undefined&&body[field]!==null&&typeof body[field]!=='string')throw new UserAdministrationError('Invalid parameters');
  for(const field of goIntegers)if(body[field]!==undefined&&body[field]!==null&&!Number.isSafeInteger(body[field]))throw new UserAdministrationError('Invalid parameters');
  // username与displayName/password保留Go字符串缺省语义，TrimSpace采用Unicode空白集。
  const username=parseGoUsername(text(body,'username')),displayName=text(body,'display_name'),password=text(body,'password');
  maxRunes(displayName,20);maxRunes(text(body,'email'),50);maxRunes(text(body,'remark'),255);
  // Go Update StructExceptPassword：更新长度必须留到proof已消费后，创建仍在入口验证。
  if(mode==='create'&&([...password].length<8||[...password].length>128))throw new UserAdministrationError('Invalid input');
  // role创建缺省0，DB宿主明确写1；更新缺省0，不直接修改系统角色。
  const role=(body.role??0) as number,userId=(body.id??0) as number;
  if(mode==='create'&&![0,1,10,100].includes(role))throw new UserAdministrationError('Invalid parameters');
  if(mode==='update'&&userId<1)throw new UserAdministrationError('Invalid parameters');
  // permissions非null map的存在性是敏感事实，{}同样不能绕过U2 proof/Root gate。
  const permissions=body.admin_permissions,matrixPresent=permissions!==undefined&&permissions!==null;
  // adminPermissions每层都复制；Object.fromEntries保留__proto__为数据键，不执行原型赋值。
  const adminPermissions=matrixPresent?Object.freeze(Object.fromEntries(Object.entries(formObject(permissions)).map(([resource,actions])=>{
    if(actions===null)return[resource,null];
    const copied=Object.fromEntries(Object.entries(formObject(actions)).map(([action,allowed])=>{
      if(allowed!==null&&typeof allowed!=='boolean')throw new UserAdministrationError('Invalid parameters');
      return[action,allowed===null?false:allowed];
    }));
    return[resource,Object.freeze(copied)];
  }))) as PermissionUpdate:undefined;
  const group=mode==='create'?'default':text(body,'group');
  if(mode==='update')maxRunes(group,64);
  return{userId:mode==='create'?0:userId,username,displayName:mode==='create'?(displayName||username):displayName,role,group,remark:mode==='create'?'':text(body,'remark'),password,matrixPresent,...(matrixPresent?{adminPermissions}:{})};
}

/** @param value HTTP单值文本。 @returns Go Atoi可精确表示的整数；语法/范围错误省略。 */
function atoi(value:unknown):number|undefined{
  if(typeof value!=='string'||!/^[-+]?\d+$/u.test(value))return undefined;
  const parsed=Number(value);return Number.isSafeInteger(parsed)?parsed:undefined;
}
/**
 * 复现正常Go筛选/排序；负页/负size不复制Go可取消LIMIT的旧行为，始终保持有界读取。
 * @param query HTTP查询对象；非法role/status语法忽略，合法未知数值仍筛选。
 * @param search 只有search端点应用keyword/group/role/status，普通列表忽略它们。
 * @returns 白名单排序及参数化筛选/分页值，未知排序回id desc且同值次序固定id desc。
 */
export function parseAdminUserQuery(query:Record<string,string>,search:boolean):AdminUserQuery{
  // rawPage/rawSize按Go优先级选择；0和坏值退回兼容别名，最终非正值只安全回退。
  const rawPage=atoi(query.p),rawSize=atoi(query.page_size)||atoi(query.ps)||atoi(query.size)||10;
  const page=rawPage!==undefined&&rawPage>0?rawPage:1,pageSize=Math.min(rawSize>0?rawSize:10,100),offset=(page-1)*pageSize;
  if(!Number.isSafeInteger(offset))throw new UserAdministrationError('Invalid pagination');
  const requested=typeof query.sort_by==='string'?query.sort_by.trim().toLowerCase():'',known=sortNames.has(requested),sortColumn=known?requested:'id';
  const sortDirection=known&&typeof query.sort_order==='string'&&query.sort_order.trim().toLowerCase()==='asc'?'ASC':'DESC';
  const keyword=search&&typeof query.keyword==='string'?query.keyword:'',group=search&&typeof query.group==='string'?query.group:'';
  return{page,pageSize,offset,sortColumn,sortDirection,keyword,keywordId:search?atoi(keyword):undefined,group,role:search?atoi(query.role):undefined,status:search?atoi(query.status):undefined};
}
