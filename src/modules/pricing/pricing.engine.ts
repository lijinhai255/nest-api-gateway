import { HttpException } from '@nestjs/common';
import { add, decimal, multiply, quota, type Decimal } from './pricing.decimal.js';
import { describePricing, pricingMaps, validatePricing } from './pricing.config.js';
import { PRICING_KEYS, type PriceSnapshot, type PricingUsage, type QuoteInput } from './pricing.types.js';
import { compileBillingExpression } from './expression/parser.js';
import { evaluateBillingExpression } from './expression/runtime.js';
import { expressionBudget } from './pricing.expression-budget.js';
import type { TokenVariable } from './expression/types.js';

/** 单次用量计数上限沿用原Relay；嵌套分类同样不能越界。 */
const MAX_TOKENS=1000000;
/** @param value 上游或Relay数字。 @returns 非负有界整数。 @throws 异常用量必须转待对账，不可免费结算。 */
function count(value:unknown,maximum=MAX_TOKENS):number{if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0||value>maximum)throw new Error('Invalid upstream usage');return value;}
/**
 * 验证完整用量及全部额外计数，保留可对账JSON，不接受未知总量。
 * @param input Relay从上游提取的usage对象。
 * @returns 独立克隆的有界用量；不伪造缺失的prompt/completion。
 */
export function validatedUsage(input:unknown):PricingUsage {
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('Incomplete upstream usage');
  // serialized 限制元数据体积，visitor限制深度和字段数，避免上游资源放大。
  const serialized=JSON.stringify(input);if(Buffer.byteLength(serialized)>65536)throw new Error('Oversized usage metadata');
  let fields=0;
  /** @param value 嵌套计数。 @param depth 当前层数。 @returns 完成深度/数值验证。 */
  const visit=(value:unknown,depth:number):void=>{
    if(depth>6||++fields>256)throw new Error('Oversized usage metadata');
    if(typeof value==='number'){count(value,MAX_TOKENS*2);return;}
    if(typeof value==='string'){if(value.length>64)throw new Error('Invalid usage metadata');return;}
    if(value===null||typeof value==='boolean')return;
    if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Invalid usage metadata');
    for(const nested of Object.values(value))visit(nested,depth+1);
  };
  visit(input,0);
  const usage=JSON.parse(serialized)as PricingUsage;
  count(usage.prompt_tokens);count(usage.completion_tokens);
  if(usage.usage_semantic!==undefined&&!['openai','anthropic'].includes(usage.usage_semantic))throw new Error('Invalid usage semantic');
  // details 中的已知字段必须为数值，不能用字符串规避计费分类。
  for(const details of [usage.prompt_tokens_details,usage.completion_tokens_details,usage.cache_creation])if(details!==undefined){
    if(!details||typeof details!=='object'||Array.isArray(details))throw new Error('Invalid usage details');
    for(const [name,value]of Object.entries(details))if(name==='cached_tokens_details'||name==='cache_write_tokens_details'){if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Invalid usage details');for(const nested of Object.values(value))count(nested);}else count(value);
  }
  for(const value of [usage.cache_read_input_tokens,usage.cache_creation_input_tokens])if(value!==undefined)count(value);
  if(usage.total_tokens!==undefined)count(usage.total_tokens,MAX_TOKENS*2);
  return usage;
}
/** @param options 全部解密Go选项。 @param model 对外模型。 @param group 实际路由组。 @param userGroup 用户所属组。 @param legacy 未导入Go配置时显式预览价格。 @returns 冻结后的精确计价快照。 */
export function snapshotFromOptions(options:Record<string,string>,model:string,group='default',userGroup=group,legacy?:{inputRate:number;outputRate:number}):PriceSnapshot {
  // description 保持编辑器、目录和真实结算使用同一有效值。
  const description=describePricing(pricingMaps(options),model,options.SelfUseModeEnabled==='true'),values=description.effective;
  validatePricing(model,description.configured,description.configured);
  // groupRatios/overrides 保存Go按用户所属组覆盖目标组的倍率，未知组沿用Go倍率1。
  const groupRatios=JSON.parse(options.GroupRatio??'{"default":1,"vip":1,"svip":1}')as Record<string,unknown>;
  const groupOverrides=JSON.parse(options.GroupGroupRatio??'{}')as Record<string,Record<string,unknown>>;
  if(!groupRatios||typeof groupRatios!=='object'||Array.isArray(groupRatios)||!groupOverrides||typeof groupOverrides!=='object'||Array.isArray(groupOverrides))throw new Error('Invalid group pricing');
  const overrides=Object.hasOwn(groupOverrides,userGroup)?groupOverrides[userGroup]:{};
  if(!overrides||typeof overrides!=='object'||Array.isArray(overrides))throw new Error('Invalid group pricing');
  const groupRatio=Object.hasOwn(overrides,group)?overrides[group]:Object.hasOwn(groupRatios,group)?groupRatios[group]:1;
  /** @param value 有效费率。 @returns 有限非负十进制最短字符串。 */
  const rate=(value:unknown):string=>{if(typeof value!=='number'||!Number.isFinite(value)||value<0)throw new Error('Invalid configured price');decimal(value);return String(value);};
  const snapshot:PriceSnapshot={schema:1,model,group,userGroup,configuredVersion:description.version,mode:'ratio',modelRatio:rate(values.ModelRatio??0),completionRatio:rate(values.CompletionRatio??1),cacheRatio:rate(values.CacheRatio??1),createCacheRatio:rate(values.CreateCacheRatio??1.25),imageRatio:rate(values.ImageRatio??1),audioRatio:rate(values.AudioRatio??1),audioCompletionRatio:rate(values.AudioCompletionRatio??1),groupRatio:rate(groupRatio)};
  if(values['billing_setting.billing_mode']==='tiered_expr'){
    snapshot.mode='expression';snapshot.expression=String(values['billing_setting.billing_expr']??'');
    if(compileBillingExpression(snapshot.expression).status!=='ready')throw new HttpException('Configured billing expression is invalid',503);
  }else if(Object.hasOwn(values,'ModelPrice')){snapshot.mode='fixed';snapshot.modelPrice=rate(values.ModelPrice);}
  else if(!Object.hasOwn(values,'ModelRatio')){
    if(legacy&&!PRICING_KEYS.some(key=>Object.hasOwn(options,key))){count(legacy.inputRate);count(legacy.outputRate);snapshot.mode='legacy';snapshot.legacyInputRate=legacy.inputRate;snapshot.legacyOutputRate=legacy.outputRate;}
    else throw new HttpException('Model pricing is not configured',503);
  }
  return Object.freeze(snapshot);
}
/** @param amount 已校验token数。 @param rate 精确倍率。 @returns 未舍入额度分数。 */
function weighted(amount:number,rate:string):Decimal{return multiply(decimal(amount),decimal(rate));}
/** @param snapshot 持久化价格快照。 @param usage 完整上游用量。 @returns expression规范token变量；仅引用的分类从总量扣除。 */
function expressionTokens(snapshot:PriceSnapshot,usage:PricingUsage):Partial<Record<TokenVariable,number>> {
  const compiled=compileBillingExpression(snapshot.expression??'');if(compiled.status!=='ready')throw new Error('Invalid billing expression');
  const used=compiled.variables,details=usage.prompt_tokens_details??{},output=usage.completion_tokens_details??{},anthropic=usage.usage_semantic==='anthropic';
  const cr=usage.cache_read_input_tokens??details.cached_tokens??0,totalCreation=usage.cache_creation_input_tokens??Math.max(details.cache_creation_tokens??0,details.cached_creation_tokens??0,details.cache_write_tokens??0,details.cache_creation_input_tokens??0),cc1h=usage.cache_creation?.ephemeral_1h_input_tokens??0,cc12h=Math.min(details.cache_creation_tokens_12h??details.cache_write_tokens_details?.ttl_12h_tokens??0,totalCreation) ;
  const tokens:Partial<Record<TokenVariable,number>>={p:usage.prompt_tokens,c:usage.completion_tokens,len:usage.prompt_tokens+(anthropic?cr+totalCreation:0),cr,cc:Math.max(0,totalCreation-(anthropic?cc1h:cc12h)),cc1h,cc12h,img:details.image_tokens??0,img_cr:details.cached_tokens_details?.image_tokens??0,img_o:output.image_tokens??0,ai:details.audio_tokens??0,ao:output.audio_tokens??0};
  // 缓存图像同时包含在缓存总量与图像总量；只在上游分类一致时拆出交集。
  if(used.has('img_cr')&&!anthropic){
    const cachedImage=tokens.img_cr!,breakdown=details.cached_tokens_details;
    let valid=cachedImage<=cr&&cachedImage<=tokens.img!&&cr<=usage.prompt_tokens&&tokens.img!<=usage.prompt_tokens-(cr-cachedImage),remaining=cr-cachedImage;
    for(const value of [breakdown?.text_tokens,breakdown?.audio_tokens])if(value!==undefined){if(value>remaining)valid=false;remaining-=value;}
    if(valid){tokens.cr!-=cachedImage;tokens.img!-=cachedImage;}else tokens.img_cr=0;
  }else tokens.img_cr=0;
  // Go语义：Claude输入不含缓存；OpenAI长TTL无单独价时额外权重仍计入p或cc。
  if(anthropic){
    if(!used.has('cr'))tokens.p!+=tokens.cr!;
    if(!used.has('cc1h')){tokens.cc!+=tokens.cc1h!*1.6;tokens.cc1h=0;}
    if(!used.has('cc')){tokens.p!+=tokens.cc!;tokens.cc=0;}
  }else{
    if(used.has('cr'))tokens.p!-=tokens.cr!;
    let ccTokens=tokens.cc!;
    if(used.has('cc12h'))tokens.p!-=tokens.cc12h!;
    else{ccTokens+=tokens.cc12h!;tokens.cc!+=tokens.cc12h!*2;tokens.cc12h=0;}
    if(used.has('cc'))tokens.p!-=ccTokens;
    else{tokens.p!+=tokens.cc!-ccTokens;tokens.cc=0;}
    for(const variable of ['cc1h','img','img_cr','ai']as const)if(used.has(variable))tokens.p!-=tokens[variable]!;
    for(const variable of ['img_o','ao']as const)if(used.has(variable))tokens.c!-=tokens[variable]!;
  }
  tokens.p=Math.max(0,tokens.p!);tokens.c=Math.max(0,tokens.c!);return tokens;
}
/**
 * 使用预留快照结算，不读取当前价格，不修改钱包。
 * @param snapshot 账本冻结的配置、组和已绑定表达式。
 * @param input 完整上游用量；缺失/负值/不合法计数抛错，账务层据此pending。
 * @returns Go半入/单请求饱和后的整数费用和元数据。
 */
export function chargePrice(snapshot:PriceSnapshot,input:PricingUsage):{quota:number;details:Record<string,unknown>} {
  if(snapshot.schema!==1)throw new Error('Invalid pricing snapshot');
  const usage=validatedUsage(input),details=usage.prompt_tokens_details??{},output=usage.completion_tokens_details??{};
  let cost:Decimal,minimum=false,metadata:Record<string,unknown>={};
  if(snapshot.mode==='fixed')cost=multiply(multiply(decimal(snapshot.modelPrice??''),decimal(500000)),decimal(snapshot.groupRatio));
  else if(snapshot.mode==='legacy')cost=add(weighted(usage.prompt_tokens,String(snapshot.legacyInputRate)),weighted(usage.completion_tokens,String(snapshot.legacyOutputRate)));
  else if(snapshot.mode==='expression'){
    const result=evaluateBillingExpression(snapshot.expression??'',{tokens:expressionTokens(snapshot,usage)});
    if(result.status!=='success')throw new Error('Billing expression cannot settle this usage');
    // runtime的fixed也按百万尺度返回，统一除百万一次，不能按billingUnit重复缩放。
    cost=multiply(multiply(decimal(result.cost),decimal(.5)),decimal(snapshot.groupRatio));
    metadata={billing_mode:'tiered_expr',matched_tier:result.matchedTier,expression_cost:result.cost};
    // Go表达式结算直接半入，不套用旧倍率的最小1额度规则。
  }else{
    const anthropic=usage.usage_semantic==='anthropic',cached=usage.cache_read_input_tokens??details.cached_tokens??0,creation=usage.cache_creation_input_tokens??Math.max(details.cache_creation_tokens??0,details.cached_creation_tokens??0,details.cache_write_tokens??0,details.cache_creation_input_tokens??0),oneHour=usage.cache_creation?.ephemeral_1h_input_tokens??0,longWrite=Math.min(details.cache_creation_tokens_12h??details.cache_write_tokens_details?.ttl_12h_tokens??0,creation),image=details.image_tokens??0,audio=details.audio_tokens??0;
    if(oneHour>creation||longWrite>creation||(!anthropic&&(cached>usage.prompt_tokens||creation>usage.prompt_tokens))||image>usage.prompt_tokens||audio>usage.prompt_tokens||(output.audio_tokens??0)>usage.completion_tokens)throw new Error('Inconsistent upstream usage');
    const base=Math.max(0,usage.prompt_tokens-(anthropic?0:cached+creation)-image-audio),outputAudio=output.audio_tokens??0;
    let tokens=add(weighted(base,'1'),weighted(cached,snapshot.cacheRatio));
    tokens=add(tokens,weighted(Math.max(0,creation-(anthropic?oneHour:longWrite)),snapshot.createCacheRatio));
    tokens=add(tokens,multiply(weighted(anthropic?oneHour:longWrite,snapshot.createCacheRatio),decimal(anthropic?1.6:2)));
    tokens=add(tokens,weighted(image,snapshot.imageRatio));tokens=add(tokens,weighted(audio,snapshot.audioRatio));
    tokens=add(tokens,weighted(usage.completion_tokens-outputAudio,snapshot.completionRatio));
    tokens=add(tokens,multiply(weighted(outputAudio,snapshot.audioRatio),decimal(snapshot.audioCompletionRatio)));
    cost=multiply(multiply(tokens,decimal(snapshot.modelRatio)),decimal(snapshot.groupRatio));
    minimum=Number(snapshot.modelRatio)>0&&Number(snapshot.groupRatio)>0&&(usage.prompt_tokens+usage.completion_tokens+cached+creation>0);
  }
  const charged=quota(cost);return{quota:minimum&&charged===0?1:charged,details:{...metadata,group:snapshot.group,group_ratio:snapshot.groupRatio,price_version:snapshot.configuredVersion}};
}
/**
 * 计算全部合法token分类与分支的保守预算，未知/不可界定表达式出站前拒绝。
 * @param snapshot 当前请求选择的不可变价格。
 * @param input 完整出站提示词上界、最大输出及表达式请求上下文。
 * @returns 预算额度及绑定必要请求事实后的快照；调用方必须将返回snapshot入账。
 */
export function quotePrice(snapshot:PriceSnapshot,input:QuoteInput):{amount:number;snapshot:PriceSnapshot} {
  count(input.promptTokens);count(input.maxOutputTokens);
  if(snapshot.mode==='expression')return expressionBudget(snapshot,input);
  if(snapshot.mode==='fixed')return{amount:chargePrice(snapshot,{prompt_tokens:0,completion_tokens:0}).quota,snapshot};
  if(snapshot.mode==='legacy')return{amount:quota(add(weighted(input.promptTokens,String(snapshot.legacyInputRate)),weighted(input.maxOutputTokens,String(snapshot.legacyOutputRate))),true),snapshot};
  // 读缓存、写缓存可重叠；各输入分类独立取上界，不把暂时的缓存折扣误当预算上限。
  const inputMultiplier=Math.max(1,Number(snapshot.cacheRatio))+2*Number(snapshot.createCacheRatio)+Math.max(1,Number(snapshot.imageRatio))+Math.max(1,Number(snapshot.audioRatio));
  const outputMultiplier=Math.max(Number(snapshot.completionRatio),Number(snapshot.audioRatio)*Number(snapshot.audioCompletionRatio),1);
  const cost=multiply(multiply(add(weighted(input.promptTokens,String(inputMultiplier)),weighted(input.maxOutputTokens,String(outputMultiplier))),decimal(snapshot.modelRatio)),decimal(snapshot.groupRatio));
  const amount=quota(cost,true);return{amount:cost.n>0n?Math.max(1,amount):0,snapshot};
}
