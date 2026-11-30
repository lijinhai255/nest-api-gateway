import type { OverridePolicy, Permission, PermissionMatrix, PolicyRow } from './authorization.types.js';
import { knownPermission, permissionCatalog } from './permission.catalog.js';

/** @param rows 当前固定规则快照。 @returns p行完整有效，否则抛错；未知ptype不执行也不丢原文。 */
export function validatePolicyRows(rows:readonly PolicyRow[]):void{
  for(const row of rows){
    if(!row||typeof row.ptype!=='string')throw new Error('Invalid authorization policy');
    if(row.ptype!=='p')continue;
    if(![row.subject,row.resource,row.action].every(value=>typeof value==='string'&&value.length>0)||!['','allow','deny'].includes(row.effect)||typeof row.legacyScope!=='string'||typeof row.legacyExtra!=='string')throw new Error('Invalid authorization policy');
  }
}
/** @param subject 当前user或派生role subject。 @param permission 已知动作。 @param rows 已校验快照。 @returns 显式deny胜allow，缺省undefined与deny不同。 */
function subjectEffect(subject:string,permission:Permission,rows:readonly PolicyRow[]):'allow'|'deny'|undefined{
  // allowed只在至少一个匹配allow且没有任何deny时生效；旧scope保留行但解释为deny。
  let allowed=false;
  for(const row of rows){
    if(row.ptype!=='p'||row.subject!==subject||row.resource!==permission.resource||row.action!==permission.action)continue;
    if(row.effect==='deny'||row.legacyExtra!==''||row.legacyScope!==''&&row.legacyScope!=='all')return'deny';
    allowed=true;
  }
  return allowed?'allow':undefined;
}
/** @param userId 当前真实用户。 @param role 当前系统角色。 @param permission 受控动作。 @param rows 固定数据库快照。 @returns Go Can：Root先allow，非Admin deny，用户override优先，再Admin baseline；不认证凭证。 */
export function canPermission(userId:number,role:number,permission:Permission,rows:readonly PolicyRow[]):boolean{
  if(!Number.isSafeInteger(role))return false;
  if(role>=100)return true;
  if(role<10||!Number.isSafeInteger(userId)||userId<1)return false;
  if(!knownPermission(permission))return false;
  validatePolicyRows(rows);
  // effect只查询当前用户，不把其他账号的allow变成全局grant。
  const effect=subjectEffect(`user:${userId}`,permission,rows);
  return effect!==undefined?effect==='allow':subjectEffect('role:admin',permission,rows)==='allow';
}
/** @param userId 当前用户。 @param role 当前角色。 @param rows 固定规则快照。 @returns 目录完整布尔矩阵；未知subject/resource不扩大矩阵。 */
export function effectivePermissions(userId:number,role:number,rows:readonly PolicyRow[]):PermissionMatrix{
  // 只有实际Admin分支读取规则；Go Can的Root/member短路不能被损坏p行改变。
  if(Number.isSafeInteger(role)&&role>=10&&role<100)validatePolicyRows(rows);
  return Object.fromEntries(permissionCatalog().map(resource=>[resource.resource,Object.fromEntries(resource.actions.map(action=>[action.action,canPermission(userId,role,{resource:resource.resource,action:action.action},rows)]))]));
}
/** @param resource 提交resource。 @param actions 其布尔map，null等同Go nil map。 @param rows 当前role baseline快照。 @returns 相对当前Admin baseline的已知差异，按action字节排序；未知键忽略。 */
export function userOverridePolicies(resource:string,actions:Record<string,boolean>|null,rows:readonly PolicyRow[]):OverridePolicy[]{
  validatePolicyRows(rows);
  // catalog只遍历已知actions；不同于当前role baseline才真正存allow/deny。
  const catalog=permissionCatalog().find(item=>item.resource===resource);
  if(!catalog)return[];
  return catalog.actions.filter(item=>actions!==null&&Object.hasOwn(actions,item.action)).flatMap(item=>{
    // desired来自已校验布尔输入；baseline包含可能由旧scope形成的deny。
    const desired=actions![item.action],permission={resource,action:item.action};
    if(typeof desired!=='boolean')throw new Error('Invalid authorization permission value');
    return desired===(subjectEffect('role:admin',permission,rows)==='allow')?[]:[{...permission,effect:desired?'allow' as const:'deny' as const}];
  }).sort((left,right)=>left.action<right.action?-1:left.action>right.action?1:0);
}
