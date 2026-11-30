import { createHash } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { DEFAULT_PRICING } from './pricing.defaults.js';
import { compileBillingExpression } from './expression/parser.js';
import { PRICING_KEYS, type PricingValues, type PricingDescription } from './pricing.types.js';

/** 各选项的模型→配置映射，插件键采用plugin::model。 */
export type PricingMaps=Record<string,Record<string,unknown>>;
/** DeepSeek内置峰时条件，来源Go builtin_billing.go。 */
const peak='weekday("Asia/Shanghai") >= 1 && weekday("Asia/Shanghai") <= 5 && ((hour("Asia/Shanghai") >= 9 && hour("Asia/Shanghai") < 12) || (hour("Asia/Shanghai") >= 14 && hour("Asia/Shanghai") < 18))';
/** 不写入配置的原版内置表达式，按需显示。 */
export const BUILTIN_EXPRESSIONS:Record<string,string>={
  'gpt-image-2':'tier("standard", p * 5 + cr * 1.25 + img * 8 + img_cr * 2 + c * 30)',
  'gpt-image-2.5-sunburst':'tier("standard", p * 5 + cr * 1.25 + img * 8 + img_cr * 2 + c * 30)',
  'gpt-image-2.5-flare':'tier("standard", p * 5 + cr * 1.25 + img * 8 + img_cr * 2 + c * 30)',
  'gpt-6-astra':'len <= 272000 ? tier("standard", p * 10 + c * 50 + cr * 1 + cc * 12.5 + cc12h * 25) : tier("long_context", p * 20 + c * 75 + cr * 2 + cc * 25 + cc12h * 50)',
  ...Object.fromEntries(['deepseek-flash','deepseek-v4-flash','deepseek-v4-flash-vision-exp'].map(name=>[name,`${peak} ? tier("peak", p * 0.3 + cr * 0.006 + c * 1.2) : tier("off_peak", p * 0.15 + cr * 0.003 + c * 0.6)`])),
  'deepseek-v4-pro':`${peak} ? tier("peak", p * 1.32 + cr * 0.044 + c * 3.96) : tier("off_peak", p * 0.66 + cr * 0.022 + c * 1.98)`,
  'deepseek-search':'tier("request", fixed(0.00075))',
  'deepseek-fetch':'tier("request", fixed(0.00075))',
};
/** @param value 价格草稿JSON。 @returns 按键递归排序的规范JSON，供跨进程CAS。 */
export function stableJson(value:unknown):string {
  if(Array.isArray(value))return`[${value.map(stableJson).join(',')}]`;
  if(value&&typeof value==='object')return`{${Object.keys(value).sort().map(key=>`${JSON.stringify(key)}:${stableJson((value as Record<string,unknown>)[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
/** @param values 某模型完整已配置价格。 @returns SHA256版本摘要，空草稿也有稳定版本。 */
export function pricingVersion(values:PricingValues):string{return createHash('sha256').update(stableJson(values)).digest('hex');}
/** @param options 加密设置解密后的原版选项。 @returns 逐项使用显式JSON图或原版默认，显式空图不混入默认。 */
export function pricingMaps(options:Record<string,string>):PricingMaps {
  // maps 不使用对象原型索引，模型名可以包含特殊属性名。
  const maps:PricingMaps=Object.create(null) as PricingMaps;
  for(const key of PRICING_KEYS){
    const value:unknown=Object.hasOwn(options,key)?JSON.parse(options[key]) as unknown:structuredClone(DEFAULT_PRICING[key]??{});
    if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Invalid pricing configuration');
    maps[key]=value as Record<string,unknown>;
  }
  return maps;
}
/** @param maps 完整选项图。 @param model 对外模型名。 @returns 此模型保存的完整草稿，不混入派生倍率。 */
export function configuredPricing(maps:PricingMaps,model:string):PricingValues {
  const values:PricingValues={};
  for(const key of PRICING_KEYS){
    if(key==='billing_setting.plugin_billing_expr'){
      const variants=Object.fromEntries(Object.entries(maps[key]).filter(([name])=>name.includes('::')&&name.slice(name.indexOf('::')+2)===model).map(([name,value])=>[name.slice(0,name.indexOf('::')),value]));
      if(Object.keys(variants).length)values[key]=variants as Record<string,string>;
    }else if(Object.hasOwn(maps[key],model))values[key]=maps[key][model] as number|string;
  }
  return values;
}
/** @param model 原版对外模型名。 @returns 与Go倍率图一致的有限通配符别名，不做任意glob匹配。 */
export function matchingModel(model:string):string {
  if(model.startsWith('gpt-4-gizmo'))return'gpt-4-gizmo-*';
  if(model.startsWith('gpt-4o-gizmo'))return'gpt-4o-gizmo-*';
  // budget后缀仅原版Gemini2.5三家族使用；-thinking被归到对应星号键。
  for(const prefix of ['gemini-2.5-flash-lite','gemini-2.5-flash','gemini-2.5-pro'])if(model.startsWith(prefix)&&model.includes('-thinking-'))return`${prefix}-thinking-*`;
  return model;
}
/** @param model 已规范模型。 @param configured 保存的输出倍率。 @returns 原版锁定规则优先于配置，非锁定模型保留自定义值。 */
export function completionRatio(model:string,configured?:number):number {
  // ratio/locked 成对承载Go getHardcodedCompletionModelRatio 的返回。
  let ratio=1,locked=false;
  if(model.endsWith('-all')||model.endsWith('-gizmo-*'))ratio=2;
  else if(model.startsWith('gpt-')){
    if(model.startsWith('gpt-4o')){ratio=model==='gpt-4o-2024-05-13'?3:model.startsWith('gpt-4o-mini-tts')?20:4;locked=model==='gpt-4o-2024-05-13';}
    else if(model.startsWith('gpt-5')){ratio=model.startsWith('gpt-5.4-nano')?6.25:model.includes('.')?6:8;locked=!model.includes('.')||model.startsWith('gpt-5.4');}
    else if(model.startsWith('gpt-4.5-preview')){ratio=2;locked=true;}
    else if(model.startsWith('gpt-4-turbo')||model.endsWith('gpt-4-1106')||model.endsWith('gpt-4-1105')){ratio=3;locked=true;}
    else ratio=2;
  }else if(model.startsWith('o1')||model.startsWith('o3')){ratio=4;locked=true;}
  else if(model==='chatgpt-4o-latest'){ratio=3;locked=true;}
  else if(model.includes('claude-3')||/claude-(?:sonnet|opus|haiku)-4/u.test(model)){ratio=5;locked=true;}
  else if(model.startsWith('mistral-')){ratio=3;locked=true;}
  else if(model.startsWith('gemini-')){
    ratio=4;locked=model.startsWith('gemini-1.5')||model.startsWith('gemini-2.0');
    if(model.startsWith('gemini-2.5-pro'))ratio=8;
    else if(model.startsWith('gemini-2.5-flash-preview'))ratio=3.5/.15;
    else if(model.startsWith('gemini-2.5-flash')&&!model.startsWith('gemini-2.5-flash-lite')||model.startsWith('gemini-robotics-er-1.5'))ratio=2.5/.3;
    else if(model.startsWith('gemini-3-pro'))ratio=model.startsWith('gemini-3-pro-image')?60:6;
  }else if(model.startsWith('command')){ratio=model==='command-r'?3:model==='command-r-plus'?5:4;locked=['command-r','command-r-plus','command-r-08-2024','command-r-plus-08-2024'].includes(model);}
  else if(['ERNIE-Speed-','ERNIE-Lite-','ERNIE-Character','ERNIE-Functions'].some(prefix=>model.startsWith(prefix))){ratio=2;locked=true;}
  else if(['llama2-70b-4096','llama3-8b-8192','llama3-70b-8192'].includes(model)){ratio=model==='llama2-70b-4096'?.8/.64:model==='llama3-8b-8192'?2:.79/.59;locked=true;}
  return configured!==undefined&&(!locked||model.includes('/'))?configured:ratio;
}
/** @param model 待编辑模型名。 @param draft 完整草稿。 @param previous 原草稿，允许原样保留已失效插件覆盖。 @returns 校验后原草稿。 @throws 非法数值/表达式或新插件覆盖返回400/501。 */
export function validatePricing(model:string,draft:unknown,previous:PricingValues={}):PricingValues {
  if(!model.trim()||model.length>256||!draft||typeof draft!=='object'||Array.isArray(draft))throw new BadRequestException('Invalid model pricing draft');
  for(const [key,value]of Object.entries(draft)){
    if(!PRICING_KEYS.includes(key as typeof PRICING_KEYS[number]))throw new BadRequestException('Unsupported pricing field');
    if(key==='billing_setting.billing_mode'){if(value!=='ratio'&&value!=='tiered_expr')throw new BadRequestException('Invalid billing mode');}
    else if(key==='billing_setting.billing_expr'){
      if(typeof value!=='string'||!value.trim()||compileBillingExpression(value).status!=='ready')throw new BadRequestException('Invalid billing expression');
    }else if(key==='billing_setting.plugin_billing_expr'){
      if(!value||typeof value!=='object'||Array.isArray(value))throw new BadRequestException('Invalid plugin pricing map');
      for(const [plugin,expression]of Object.entries(value))if(typeof expression!=='string'||!expression.trim()||compileBillingExpression(expression).status!=='ready'||(previous[key] as Record<string,string>|undefined)?.[plugin]!==expression)throw new BadRequestException('Plugin pricing requires an installed provider usage schema');
    }else if(typeof value!=='number'||!Number.isFinite(value)||value<0)throw new BadRequestException('Price must be a finite nonnegative number');
  }
  const values=draft as PricingValues;
  if(values['billing_setting.billing_mode']==='tiered_expr'&&!values['billing_setting.billing_expr']&&!BUILTIN_EXPRESSIONS[model])throw new BadRequestException('Billing expression is required');
  return values;
}
/** @param maps 读取的价格图。 @param model 编辑模型名。 @param draft 完整替换草稿。 @returns 原地变更图，不修改其他模型。 */
export function replacePricing(maps:PricingMaps,model:string,draft:PricingValues):void {
  for(const key of PRICING_KEYS){
    if(key==='billing_setting.plugin_billing_expr'){
      for(const name of Object.keys(maps[key]))if(name.slice(name.indexOf('::')+2)===model)delete maps[key][name];
      for(const [plugin,expression]of Object.entries((draft[key]??{})as Record<string,string>))maps[key][`${plugin}::${model}`]=expression;
    }else{delete maps[key][model];if(Object.hasOwn(draft,key))maps[key][model]=draft[key];}
  }
}
/** @param maps 原版配置图。 @param model 对外模型名。 @param selfUse 未配置模型是否用37.5倍率。 @returns 配置和引擎有效值，含Go缓存展示模式。 */
export function describePricing(maps:PricingMaps,model:string,selfUse=false):PricingDescription {
  const configured=configuredPricing(maps,model),effective=structuredClone(configured),alias=matchingModel(model);
  for(const key of ['ModelPrice','ModelRatio','CompletionRatio','AudioRatio','AudioCompletionRatio']as const){delete effective[key];if(Object.hasOwn(maps[key],alias))effective[key]=maps[key][alias]as number;}
  let mode=effective['billing_setting.billing_mode'];
  if(!mode&&BUILTIN_EXPRESSIONS[model]&&!Object.hasOwn(effective,'ModelPrice')&&!Object.hasOwn(effective,'ModelRatio'))mode='tiered_expr';
  if(mode==='tiered_expr'){effective['billing_setting.billing_mode']=mode;effective['billing_setting.billing_expr']??=BUILTIN_EXPRESSIONS[model];}
  else if(!Object.hasOwn(effective,'ModelPrice')){
    if(!Object.hasOwn(effective,'ModelRatio')&&selfUse)effective.ModelRatio=37.5;
    effective.CompletionRatio=completionRatio(alias,effective.CompletionRatio as number|undefined);
    effective.CacheRatio??=1;effective.CreateCacheRatio??=1.25;effective.ImageRatio??=1;
  }
  const lower=model.toLowerCase();
  const cache_write_mode=lower.includes('claude')?'claude_ttl':Object.hasOwn(configured,'CreateCacheRatio')?lower.includes('gpt')?'openai_ttl':'standard':'none';
  return{configured,effective,version:pricingVersion(configured),cache_write_mode,billing_details:{}};
}

/**
 * 复现Go HasModelBillingConfig的配置存在性，供项目默认模型选择；不试算或执行表达式。
 * @param maps 同一配置快照的Go价格图，显式空图不混入默认。
 * @param model 启用渠道中的公开模型名，价格别名沿用matchingModel。
 * @param selfUse Go SelfUseModeEnabled；未配置倍率在此模式下按37.5视为可计费。
 * @returns 有按次价/倍率（含0）或tiered_expr非空表达式时true；不代表上游协议已实现。
 */
export function hasModelBillingConfig(maps: PricingMaps, model: string, selfUse = false): boolean {
  // alias与Go GetModelPrice/GetModelRatio共用归一，不能把免费0当作未配置。
  const alias = matchingModel(model);
  if (Object.hasOwn(maps.ModelPrice, alias) || Object.hasOwn(maps.ModelRatio, alias) || selfUse) return true;
  // effective包含原版内置表达式回退；这里只核对有值，表达式执行有效性由实际计价入口拒绝。
  const effective = describePricing(maps, model).effective;
  const expression = effective['billing_setting.billing_expr'];
  return effective['billing_setting.billing_mode'] === 'tiered_expr' && typeof expression === 'string' && Boolean(expression.trim());
}
