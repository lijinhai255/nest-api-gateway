import type { Permission, ResourceDefinition, RoleDefinition } from './authorization.types.js';

/** Go默认仅Admin的channel三项为allow；seed与声明目录共用，不能隐式授予其它资源。 */
export const ADMIN_BASELINE_ACTIONS=Object.freeze(['read','operate','write']);
/** registry按Go资源文件注册顺序；每次对外返回深拷贝，不泄漏可变全局。 */
const definitions:ResourceDefinition[]=[
  {resource:'audit',label_key:'Audit Logs',actions:[{action:'read',label_key:'View other accounts\' audit logs',description_key:'View audit records from user and admin roles. Root records are always excluded.'}]},
  {resource:'channel',label_key:'Channel Management',actions:[
    {action:'read',label_key:'Read channels',description_key:'View channel lists and details without secrets.'},
    {action:'operate',label_key:'Operate channels',description_key:'Test channels, refresh balances, and enable/disable individual, batch, or tagged channels.'},
    {action:'write',label_key:'Edit channel routing',description_key:'Edit non-sensitive settings such as models, groups, and routing rules.'},
    {action:'sensitive_write',label_key:'Edit sensitive channel settings',description_key:'Create channels or edit keys, base URLs, and overrides.'},
    {action:'secret_view',label_key:'View channel secrets',description_key:'Reserved for viewing complete channel keys after secure verification.'},
  ]},
  {resource:'task_plugin',label_key:'Task Plugin',actions:[{action:'bind',label_key:'Bind task plugins',description_key:'List registered task plugins and bind them when creating or editing task plugin channels.'}]},
];
/** @returns Go目录的独立深拷贝；不表示对应HTTP权限已接线。 */
export function permissionCatalog():ResourceDefinition[]{return structuredClone(definitions);}
/** @param permission 服务端/策略输入动作。 @returns 仅已知7项为true；不执行Root例外。 */
export function knownPermission(permission:Permission):boolean{return definitions.some(resource=>resource.resource===permission.resource&&resource.actions.some(action=>action.action===permission.action));}
/** @param key 资源名。 @returns true表示可替换的已知resource；未知输入忽略，不成为新grant。 */
export function knownResource(key:string):boolean{return definitions.some(resource=>resource.resource===key);}
/** @returns root/admin声明角色，不应用用户overrides或旧scope。 */
export function authorizationRoles():RoleDefinition[]{
  return ['root','admin'].map(key=>({key,name:key==='root'?'Root':'Admin',built_in:true,superuser:key==='root',grants:Object.fromEntries(definitions.map(resource=>[resource.resource,Object.fromEntries(resource.actions.map(action=>[action.action,key==='root'||resource.resource==='channel'&&ADMIN_BASELINE_ACTIONS.includes(action.action)]))]))}));
}
