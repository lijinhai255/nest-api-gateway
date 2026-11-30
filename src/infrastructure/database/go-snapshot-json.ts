/** Node24 JSON.parse reviver的原始数字文本；仅文件边界使用，不改业务SQL数字类型。 */
const sourceJSON=JSON as unknown as {parse(text:string,reviver:(this:object,key:string,value:unknown,context:{source?:string})=>unknown):unknown};

/**
 * 解析受保护完整快照；审计对象内不允许普通JSON.parse静默改写原数字。
 * @param encoded 私有来源文件原文，不能先JSON.parse再传入。other若原本是JSON文本string则完整保留。
 * @returns 现有普通JSON对象/number合同；审计数字无法逐词法round-trip则明确拒绝，不伪造恢复值。
 * @throws 非法JSON或审计高精小数/不安全整数/数字词法被改写时抛固定错误，绝不带私有原文。
 */
export function parseGoSnapshotJSON(encoded:string):unknown{
 // lexemes按reviver的真实holder+own key留原词法；遍历阶段才确定它是否属于audit_logs。
 const lexemes=new WeakMap<object,Map<string,string>>();let snapshot:unknown;
 try{
  snapshot=sourceJSON.parse(encoded,function(key,value,context){
   if(typeof value==='number'){
    const fields=lexemes.get(this)??new Map<string,string>();fields.set(key,context.source??'');lexemes.set(this,fields);
   }
   return value;
  });
 }catch{throw new Error('Invalid Go snapshot JSON');}
 if(!snapshot||typeof snapshot!=='object'||Array.isArray(snapshot))throw new Error('Invalid Go snapshot JSON');
 /** @param value 已解析审计子树。 @param depth 有界嵌套，源文件无可执行getter。 @returns 确认数字序列化仍等于原词法；不修改原对象。 */
 const check=(value:unknown,depth=0):void=>{
  if(depth>100)throw new Error('Go audit snapshot requires an exact numeric representation');
  if(!value||typeof value!=='object')return;
  for(const[key,item]of Object.entries(value)){
   if(typeof item==='number'){
    const original=lexemes.get(value)?.get(key);
    if(!Number.isFinite(item)||Number.isInteger(item)&&!Number.isSafeInteger(item)||original===undefined||JSON.stringify(item)!==original)throw new Error('Go audit snapshot requires an exact numeric representation');
   }else check(item,depth+1);
  }
 };
 // 其它38表继续原number()等既有映射；不将合法业务int变成rawJSON wrapper或string。
 check((snapshot as Record<string,unknown>).audit_logs);
 return snapshot;
}
