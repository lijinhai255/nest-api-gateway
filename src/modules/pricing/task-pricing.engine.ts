import { BadRequestException, HttpException } from '@nestjs/common';
import { snapshotFromOptions } from './pricing.engine.js';
import { configuredPricing, describePricing, matchingModel, pricingMaps, pricingVersion } from './pricing.config.js';
import { DEFAULT_PRICING } from './pricing.defaults.js';
import { compatiblePluginExpression, pluginSchema, type PricingPlugin, type UsageSchema } from './pricing.plugins.js';
import { compileBillingExpression } from './expression/parser.js';
import { evaluateBillingExpression } from './expression/runtime.js';
import { visitExpression } from './expression/types.js';
import { expressionBudget } from './pricing.expression-budget.js';
import { MAX_REQUEST_QUOTA } from './pricing.decimal.js';
import type { TaskFact, TaskFactBound, TaskPriceQuote, TaskPriceSnapshot, TaskQuoteInput, TaskUsageBounds, TaskUsageFacts } from './task-pricing.types.js';

/** source的时长/通用倍率上限为3600秒，图片数量上限为128。 */
const MAX_DURATION=3600,MAX_COUNT=128;
/** @param schema 已声明事实Schema。 @returns Go单位对应的安全数值上限。 */
function factLimit(schema:UsageSchema[string]):number{return schema.unit==='count'?MAX_COUNT:schema.unit==='credit'||schema.unit==='token'?MAX_REQUEST_QUOTA:MAX_DURATION;}
/** @param schema 真实注册插件的完整Schema。 @returns 只保留定价必需类型/单位/枚举的安全副本。 */
function pricingSchema(schema:UsageSchema):UsageSchema {
  const clean:UsageSchema={};if(Object.keys(schema).length>128)throw new BadRequestException('Task usage schema is too large');
  for(const[key,field]of Object.entries(schema)){
    if(!/^[A-Za-z0-9_.-]{1,128}$/u.test(key)||['__proto__','constructor','prototype'].includes(key)||/^(?:api[-_]?key|password|secret|authorization|cookie|credential|access[-_]?token)$/iu.test(key))throw new BadRequestException('Unsafe task usage schema');
    if(!field||typeof field!=='object'||Array.isArray(field))throw new BadRequestException('Invalid task usage schema');
    if(field.enum!==undefined&&(!Array.isArray(field.enum)||!field.enum.length||field.enum.length>128||field.enum.some(value=>typeof value!=='string'||value.length>128)))throw new BadRequestException('Invalid task usage enum');
    if(!field.enum&&field.type!=='number'&&field.type!=='boolean')throw new BadRequestException('Task usage strings require a declared enum');
    clean[key]={type:field.enum?'string':field.type,...(field.unit===undefined?{}:{unit:String(field.unit)}),...(field.enum?{enum:[...field.enum]}:{})};
  }
  return clean;
}
/** @param schema 冻结Schema。 @param raw extractUsage/完成钩子的候选事实。 @returns 只保留已声明安全标量；未知字段丢弃，已知错误类型拒绝。 */
export function validatedTaskFacts(schema:UsageSchema,raw:unknown):TaskUsageFacts {
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Buffer.byteLength(JSON.stringify(raw))>32768)throw new BadRequestException('Invalid task usage facts');
  const facts:TaskUsageFacts={},source=raw as Record<string,unknown>;
  for(const[key,field]of Object.entries(schema))if(Object.hasOwn(source,key)&&source[key]!==undefined){
    const value=source[key];
    if(field.enum){if(typeof value!=='string'||!field.enum.includes(value))throw new BadRequestException('Task usage enum is invalid');facts[key]=value;}
    else if(field.type==='boolean'){if(typeof value!=='boolean')throw new BadRequestException('Task usage boolean is invalid');facts[key]=value;}
    else{if(typeof value!=='number'||!Number.isFinite(value)||value<0||value>factLimit(field))throw new BadRequestException('Task usage number exceeds its schema limit');facts[key]=value;}
  }
  // Go完成钩子的三种原生计数即使未声明Schema也可提供；只保留有界数值，不允许扩展字符串。
  for(const key of ['totalTokens','completionTokens','upstreamUnits'])if(!Object.hasOwn(schema,key)&&Object.hasOwn(source,key)&&source[key]!==undefined){
    const value=source[key];if(typeof value!=='number'||!Number.isFinite(value)||value<0||value>MAX_REQUEST_QUOTA)throw new BadRequestException('Invalid native task usage counter');facts[key]=Math.trunc(value);
  }
  return facts;
}
/** @param schema 冻结的声明。 @param input 宿主已证明边界。 @param required 公式依赖的事实字段。 @param facts 提交候选事实。 @returns 仅引用字段的严格边界，未声明/缺失/超限均拒绝。 */
function validatedBounds(schema:UsageSchema,input:TaskUsageBounds|undefined,required:Set<string>,facts:TaskUsageFacts):TaskUsageBounds {
  const bounds:TaskUsageBounds={};
  for(const key of required){
    const field=schema[key],bound=input&&Object.hasOwn(input,key)?input[key]:undefined;
    if(!field||!bound||!Object.hasOwn(facts,key))throw new BadRequestException('Every task usage dependency requires facts and a host bound');
    if(field.enum||field.type==='boolean'){
      if(!('values'in bound)||!Array.isArray(bound.values)||!bound.values.length||bound.values.length>128||bound.values.some(value=>field.enum?!field.enum.includes(value):typeof value!=='boolean'))throw new BadRequestException('Invalid task usage enum bound');
      bounds[key]={values:[...new Set(bound.values)]};
    }else{
      if(!('min'in bound)||typeof bound.min!=='number'||typeof bound.max!=='number'||!Number.isFinite(bound.min)||!Number.isFinite(bound.max)||bound.min<0||bound.max<bound.min||bound.max>factLimit(field))throw new BadRequestException('Invalid task usage numeric bound');
      bounds[key]={min:bound.min,max:bound.max};
    }
    assertFactBound(facts[key],bounds[key]);
  }
  return bounds;
}
/** @param fact 已验证标量。 @param bound 预留边界。 @returns 验证通过，否则拒绝超预算风险。 */
function assertFactBound(fact:TaskFact,bound:TaskFactBound):void {
  if('min'in bound?(typeof fact!=='number'||fact<bound.min||fact>bound.max):!bound.values.includes(fact as string|boolean))throw new BadRequestException('Actual task usage exceeds its reservation bound');
}
/** @param value Go浮点额度。 @param strict true为预留，溢出直接拒绝。 @param round true按表达式半入，false按legacy截断。 @returns source单请求int32额度。 */
function taskQuota(value:number,strict:boolean,round=false):number {
  if(!Number.isFinite(value)||value<0){if(!strict&&value===Infinity)return MAX_REQUEST_QUOTA;throw new BadRequestException('Invalid task quota');}
  if(value>MAX_REQUEST_QUOTA){if(strict)throw new BadRequestException('Task pricing budget exceeds the Go quota limit');return MAX_REQUEST_QUOTA;}
  return round?Math.round(value):Math.trunc(value);
}
/** @param facts 已验证提交事实。 @returns 与Go正数OtherRatios一致的乘积，0不把已有价格变成免费。 */
function multiplier(facts:TaskUsageFacts):number {
  let product=1;for(const key of Object.keys(facts).sort()){const value=facts[key];if(typeof value==='number'&&value>0)product*=value;}
  if(!Number.isFinite(product))throw new BadRequestException('Task billing multiplier is unbounded');return product;
}
/**
 * 提交前按真实固定插件/模型价格构造不可变任务预算。
 * @param options 当前解密Go价格设置。
 * @param input 宿主验证后的身份、pin和extractUsage事实/可证明边界。
 * @param plugin 实际可执行且启用的同版本插件元数据，不能使用客户端提供的清单。
 * @returns JSON可持久化的预算与kind:task快照；无界价格在出站前拒绝。
 */
export function quoteTaskFromOptions(options:Record<string,string>,input:TaskQuoteInput,plugin:PricingPlugin):TaskPriceQuote {
  if([input.model,input.group,input.userGroup,input.pluginKey,input.pluginVersion].some(value=>typeof value!=='string'||!value.trim()||value.length>256)||input.mappedModel!==undefined&&(typeof input.mappedModel!=='string'||!input.mappedModel.trim()||input.mappedModel.length>256))throw new BadRequestException('Invalid task pricing identity');
  if(!plugin.enabled||plugin.key!==input.pluginKey||!plugin.version||plugin.version!==input.pluginVersion||!plugin.sourceHash||plugin.sourceHash!==input.sourceHash||!/^[a-f0-9]{64}$/u.test(input.sourceHash))throw new BadRequestException('Task plugin pin does not match the executable source');
  const canonical=plugin.models.includes(input.mappedModel??'')?input.mappedModel!:plugin.models.includes(input.model)?input.model:undefined;
  if(!canonical)throw new BadRequestException('Task plugin does not declare this model');
  const schema=pricingSchema(pluginSchema(plugin,canonical)),facts=validatedTaskFacts(schema,input.facts),maps=pricingMaps(options),original=describePricing(maps,input.model,options.SelfUseModeEnabled==='true'),mapped=input.mappedModel?describePricing(maps,input.mappedModel,options.SelfUseModeEnabled==='true'):undefined;
  // 插件专属原名/映射名覆盖优先，其次模型原名/映射名的显式表达式模式。
  const pluginPrices=maps['billing_setting.plugin_billing_expr'];
  const originalKey=`${plugin.key}::${input.model}`,mappedKey=`${plugin.key}::${input.mappedModel??''}`;
  const overridden=Object.hasOwn(pluginPrices,originalKey)||!!input.mappedModel&&Object.hasOwn(pluginPrices,mappedKey);
  let expression=overridden?String(Object.hasOwn(pluginPrices,originalKey)?pluginPrices[originalKey]:pluginPrices[mappedKey]):original.effective['billing_setting.billing_mode']==='tiered_expr'?String(original.effective['billing_setting.billing_expr']??''):mapped?.effective['billing_setting.billing_mode']==='tiered_expr'?String(mapped.effective['billing_setting.billing_expr']??''):undefined;
  const scoped={...options},model=input.model;
  if(expression!==undefined){
    if(!compatiblePluginExpression(expression,schema,overridden,!!plugin.relay))throw new BadRequestException('Task expression is incompatible with the selected plugin schema');
    scoped['billing_setting.billing_mode']=JSON.stringify({...maps['billing_setting.billing_mode'],[model]:'tiered_expr'});scoped['billing_setting.billing_expr']=JSON.stringify({...maps['billing_setting.billing_expr'],[model]:expression});
  }else{
    // Go任务按次价在显式图未命中时仍回退该模型内置按次默认。
    const alias=matchingModel(model),price=Object.hasOwn(maps.ModelPrice,alias)?maps.ModelPrice[alias]:DEFAULT_PRICING.ModelPrice[model];
    if(price!==undefined)scoped.ModelPrice=JSON.stringify({...maps.ModelPrice,[alias]:price});
    else if(plugin.relay)throw new BadRequestException('Task provider cannot charge a shared chat ratio');
  }
  const price=snapshotFromOptions(scoped,model,input.group,input.userGroup);
  if(price.mode==='legacy')throw new HttpException('Task pricing is not configured',503);
  // task价格版本取真实未合成的原模型草稿，而不是临时选择表达式图。
  const snapshot:TaskPriceSnapshot={...price,kind:'task',mode:expression===undefined?price.mode as'fixed'|'ratio':'expression',configuredVersion:pricingVersion(configuredPricing(maps,model)),task:{pluginKey:plugin.key,pluginVersion:input.pluginVersion,sourceHash:input.sourceHash,usageSchema:schema,submissionFacts:facts,bounds:{},completionUsageRequired:false,perCall:expression===undefined&&price.mode==='fixed',baseQuota:0,multiplier:1,quotedQuota:0}};
  if(expression!==undefined){
    const compiled=compileBillingExpression(expression);if(compiled.status!=='ready')throw new BadRequestException('Invalid task billing expression');
    const required=new Set<string>();visitExpression(compiled.ast,node=>{if(node.kind==='call'&&node.name==='u'){const key=node.args[0];if(key.kind!=='literal'||typeof key.value!=='string')throw new BadRequestException('Task usage field must be static');required.add(key.value);}});
    snapshot.task.bounds=validatedBounds(schema,input.bounds,required,facts);snapshot.task.completionUsageRequired=required.size>0&&plugin.completionUsageRequired===true;
    const budget=expressionBudget(snapshot,{promptTokens:0,maxOutputTokens:0,request:{body:{},headers:{}},now:input.now},{bounds:snapshot.task.bounds});
    snapshot.expression=budget.snapshot.expression;snapshot.expressionBound=budget.snapshot.expressionBound;snapshot.task.quotedQuota=budget.amount;
    return{amount:budget.amount,snapshot:Object.freeze(snapshot)};
  }
  snapshot.task.multiplier=multiplier(facts);
  const base=price.mode==='fixed'?Number(price.modelPrice)*500000*Number(price.groupRatio):Number(price.modelRatio)/2*500000*Number(price.groupRatio);
  snapshot.task.baseQuota=taskQuota(base,true);snapshot.task.quotedQuota=taskQuota(snapshot.task.baseQuota*snapshot.task.multiplier,true);
  if(price.mode==='ratio'){
    if(!Number.isSafeInteger(input.totalTokensBound)||input.totalTokensBound!<0||input.totalTokensBound!>MAX_REQUEST_QUOTA)throw new BadRequestException('Ratio-only task requires a host token bound');
    snapshot.task.totalTokensBound=input.totalTokensBound;
    snapshot.task.quotedQuota=Math.max(snapshot.task.quotedQuota,taskQuota(input.totalTokensBound!*Number(price.modelRatio)*Number(price.groupRatio)*snapshot.task.multiplier,true));
  }
  return{amount:snapshot.task.quotedQuota,snapshot:Object.freeze(snapshot)};
}
/**
 * 从持久化任务快照结算；不读取当前插件或管理员价格。
 * @param snapshot 提交前已固定的源码/Schema/预算。
 * @param raw 完成钩子可信候选事实；无钩子可省略并沿用提交事实。
 * @returns 最终任务费用与白名单事实；超界/缺少所需完成事实抛错由账务保留预算。
 */
export function chargeTaskPrice(snapshot:TaskPriceSnapshot,raw?:unknown):{quota:number;facts:TaskUsageFacts;details:Record<string,unknown>} {
  if(snapshot.kind!=='task'||snapshot.schema!==1||!snapshot.task||!/^[a-f0-9]{64}$/u.test(snapshot.task.sourceHash))throw new BadRequestException('Invalid task pricing snapshot');
  const context=snapshot.task,schema=pricingSchema(context.usageSchema);
  if(context.completionUsageRequired&&raw===undefined)throw new BadRequestException('Task completion usage is required');
  const facts={...validatedTaskFacts(schema,context.submissionFacts),...(raw===undefined?{}:validatedTaskFacts(schema,raw))};
  let charged:number,matchedTier='';
  if(snapshot.mode==='fixed')charged=context.quotedQuota;
  else if(snapshot.mode==='expression'){
    for(const[key,bound]of Object.entries(context.bounds))assertFactBound(facts[key],bound);
    const compiled=compileBillingExpression(snapshot.expression??'',snapshot.expressionBound===true);if(compiled.status!=='ready'||compiled.variables.size||compiled.functions.has('fixed'))throw new BadRequestException('Invalid task expression snapshot');
    const result=evaluateBillingExpression(compiled,{usage:facts,request:{body:{},headers:{}}});
    if(result.status!=='success'||result.billingUnit!=='token')throw new BadRequestException('Task usage expression cannot be settled');
    charged=taskQuota(result.cost*500000*Number(snapshot.groupRatio),false,true);matchedTier=result.matchedTier;
  }else{
    const tokens=typeof facts.upstreamUnits==='number'&&facts.upstreamUnits>0?Math.trunc(facts.upstreamUnits):typeof facts.totalTokens==='number'&&facts.totalTokens>0?Math.trunc(facts.totalTokens):typeof facts.completionTokens==='number'?Math.trunc(facts.completionTokens):0;
    if(typeof tokens!=='number'||!Number.isSafeInteger(tokens)||tokens<0||tokens>(context.totalTokensBound??0))throw new BadRequestException('Actual task tokens exceed their reservation bound');
    charged=tokens>0?taskQuota(tokens*Number(snapshot.modelRatio)*Number(snapshot.groupRatio)*context.multiplier,false):taskQuota(context.baseQuota*context.multiplier,false);
  }
  if(charged>context.quotedQuota)throw new BadRequestException('Task charge exceeds its reservation budget');
  return{quota:charged,facts,details:{is_task:true,billing_mode:snapshot.mode==='expression'?'tiered_expr':'ratio',matched_tier:matchedTier,plugin_key:context.pluginKey,plugin_version:context.pluginVersion,source_hash:context.sourceHash,usage_facts:facts,group_ratio:Number(snapshot.groupRatio),model_price:snapshot.modelPrice===undefined?undefined:Number(snapshot.modelPrice),model_ratio:Number(snapshot.modelRatio)}};
}
