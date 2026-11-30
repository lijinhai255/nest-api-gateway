import type { SchemaObject } from '@nestjs/swagger';

/** API中所有时间使用Unix秒，不以ISO字符串代替。 */
const timestamp:SchemaObject={type:'integer',minimum:0};
/** Go业务失败可能使用HTTP200，没有伪造data/bundle。 */
const failure:SchemaObject={type:'object',required:['success','message'],properties:{success:{type:'boolean',enum:[false]},message:{type:'string'},code:{type:'string'}}};
/** @param data 当前路由真实成功数据。 @returns 明确区分成功与HTTP200业务失败的信封。 */
export function oauthEnvelope(data:SchemaObject):SchemaObject{return{oneOf:[{type:'object',required:['success','message','data'],properties:{success:{type:'boolean',enum:[true]},message:{type:'string'},data}},failure]};}
/** 原前端state返回对象，首片没有authorization_url/PKCE字段。 */
export const oauthStateEnvelope=oauthEnvelope({type:'object',required:['flow_token','expires_at'],properties:{flow_token:{type:'string',pattern:'^[A-Za-z0-9_-]{43}$'},expires_at:timestamp}});
/** 当前网关真实会话元数据，无refresh明文/凭证hash。 */
const session:SchemaObject={type:'object',required:['sid','current','login_method','ip','user_agent','created_at','last_active_at','expires_at'],properties:{sid:{type:'string'},current:{type:'boolean',enum:[true]},login_method:{type:'string',enum:['github']},ip:{type:'string'},user_agent:{type:'string'},created_at:timestamp,last_active_at:timestamp,expires_at:timestamp}};
/** 当前Auth白名单用户的关键字段，兼容额外已公开偏好/权限字段。 */
const user:SchemaObject={type:'object',required:['id','username','display_name','role','status','quota','has_password','github_id'],properties:{id:{type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER},username:{type:'string'},display_name:{type:'string'},role:{type:'integer',enum:[1,10,100]},status:{type:'integer',enum:[1]},quota:{type:'integer',minimum:-Number.MAX_SAFE_INTEGER,maximum:Number.MAX_SAFE_INTEGER},has_password:{type:'boolean'},github_id:{type:'string'},group:{type:'string'},email:{type:'string'},permissions:{type:'object',additionalProperties:true}},additionalProperties:true};
/** 完成GitHub主认证且无需MFA时的真实bundle，refresh只写HttpOnly Cookie。 */
const bundle:SchemaObject={type:'object',required:['access_token','token_type','access_expires_at','session','user'],properties:{access_token:{type:'string',pattern:'^[A-Za-z0-9_-]{43}$'},token_type:{type:'string',enum:['Bearer']},access_expires_at:timestamp,session,user}};
/** 首片真实TOTP/备用码挑战；不宣称未实现Passkey登录。 */
const challenge:SchemaObject={type:'object',required:['require_verification','flow_token','expires_at','methods'],properties:{require_verification:{type:'boolean',enum:[true]},flow_token:{type:'string'},expires_at:timestamp,methods:{type:'array',minItems:1,items:{type:'object',required:['method','available'],properties:{method:{type:'string',enum:['2fa']},available:{type:'boolean'},reason:{type:'string'}}}}}};
/** bind不返回session/奖励；通知失败只通过warning表示已提交动作。 */
const binding:SchemaObject={type:'object',required:['action','notification_warning'],properties:{action:{type:'string',enum:['bind']},notification_warning:{type:'boolean'}}};
/** verify只返回一分钟单次proof，原scope/context在服务端精确绑定。 */
const proof:SchemaObject={type:'object',required:['proof_token','expires_at','method','scope'],properties:{proof_token:{type:'string'},expires_at:timestamp,method:{type:'string',enum:['oauth']},scope:{type:'string'}}};
/** 根据原服务器intent分开的四种互斥成功结果。 */
export const oauthCallbackEnvelope=oauthEnvelope({oneOf:[bundle,challenge,binding,proof]});
