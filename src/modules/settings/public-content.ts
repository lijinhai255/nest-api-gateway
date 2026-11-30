import {createHash} from 'node:crypto';
/** Go common.digestAnchor的包路径摘要，保留原public-content:v1缓存协议。 */
const digestSeed=createHash('sha256').update('github.com/QuantumNous/new-api/common').digest();
/** @param value 公开内容原字符串。 @returns 与Go namespace/content算法一致的弱ETag，不含秘密设置。 */
export function publicContentTag(value:string):string {
  return `W/"${createHash('sha256').update(digestSeed).update('\0public-content:v1\0').update(value).digest('hex')}"`;
}
/** @param header If-None-Match原始HTTP头。 @param tag 当前弱ETag。 @returns RFC弱比较是否命中，包括逗号候选及*。 */
export function matchesTag(header:string|undefined,tag:string):boolean {
  if(!header?.trim())return false;if(header.trim()==='*')return true;
  // expected/candidate忽略W/，不移除实体标签引号或内容，防止部分匹配。
  const expected=tag.replace(/^W\//u,'');
  return header.split(',').some(candidate=>candidate.trim().replace(/^W\//u,'')===expected);
}
/**
 * 将实际宿主能力叠加在用户保存的侧栏偏好上，避免未实现功能被配置值伪装启用。
 * @param text 原Go SidebarModulesAdmin JSON；空/损坏配置使用默认对象。
 * @returns 保留其余偏好、仅将未实现宿主标false的JSON；侧栏不作为授权依据。
 */
export function capabilitySidebar(text:string):string {
 // parsed保留已保存可见性；disabled只列本版本确实没有执行宿主的菜单项。
 let parsed:unknown;try{parsed=JSON.parse(text||'{}');}catch{parsed={};}
 const sidebar:Record<string,unknown>=parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?{...parsed}:{};
 const disabled:Record<string,Record<string,boolean>>={chat:{chat:false},console:{audit:false,midjourney:false},admin:{subscription:false}};
 for(const [section,fields]of Object.entries(disabled)){
  // saved是该组原偏好；布尔格式保留enabled，不能把显式隐藏变成默认显示。
  const saved=sidebar[section],group=saved&&typeof saved==='object'&&!Array.isArray(saved)?saved as Record<string,unknown>:typeof saved==='boolean'?{enabled:saved}:{};
  sidebar[section]={...group,...fields};
 }
 return JSON.stringify(sidebar);
}
