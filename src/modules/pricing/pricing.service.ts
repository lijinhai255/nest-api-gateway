import { BadRequestException, ConflictException, Inject, Injectable, Optional } from '@nestjs/common';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import { SecretsService } from '../../common/secrets.service.js';
import { GO_OPTIONS_LOCK, readGoOptions, writeGoOptions } from '../../infrastructure/settings/go-options.js';
import { BUILTIN_EXPRESSIONS, configuredPricing, describePricing, pricingMaps, pricingVersion, replacePricing, validatePricing, type PricingMaps } from './pricing.config.js';
import { chargePrice, quotePrice, snapshotFromOptions } from './pricing.engine.js';
import { PRICING_KEYS, type PricingValues, type PriceSnapshot, type PricingUsage, type QuoteInput } from './pricing.types.js';
import { PRICING_PLUGIN_SOURCE, compatiblePluginExpression, pluginSchema, type PricingPlugin, type PricingPluginSource } from './pricing.plugins.js';
import { decimal, multiply, type Decimal } from './pricing.decimal.js';
import { quoteTaskFromOptions } from './task-pricing.engine.js';
import type { TaskPriceQuote, TaskQuoteInput } from './task-pricing.types.js';

/** @param value 金额乘积，分母只能是10幂。 @returns 无浮点误差的表达式数字字面量。 */
function decimalLiteral(value:Decimal):string {
  const places=value.d.toString().length-1,digits=value.n.toString().padStart(places+1,'0');
  return places?`${digits.slice(0,-places)}.${digits.slice(-places)}`.replace(/\.?0+$/u,''):digits;
}
/** 统一价格配置与出站计价入口；设置读写使用跨实例数据库锁与完整模型CAS。 */
@Injectable()
export class PricingService {
  /** @param database 唯一事务池。 @param secrets 加密Go设置。 @param plugins 可选真实插件元数据；缺失时不能宣称兼容工厂。 */
  constructor(private readonly database:DatabaseService,private readonly secrets:SecretsService,@Optional()@Inject(PRICING_PLUGIN_SOURCE)private readonly plugins?:PricingPluginSource){}
  /** @returns 实际注册插件，无适配器时为空；已保存覆盖仍被标记stale。 */
  private pluginList():Promise<PricingPlugin[]>{return this.plugins?.list()??Promise.resolve([]);}
  /** @param model 对外模型。 @param group 目标组，默认default。 @param userGroup 用户所属组，默认目标组。 @returns 出站时冻结的价格；导入Go后未知模型不回退演示价。 */
  async snapshot(model:string,group='default',userGroup=group):Promise<PriceSnapshot>{
    const options=await readGoOptions(this.database,this.secrets);
    // legacy 仅纯Nest预览库可使用，导入记录或Go价格选项存在时严格禁止回退。
    let legacy:{inputRate:number;outputRate:number}|undefined;
    if(!PRICING_KEYS.some(key=>Object.hasOwn(options,key))&&!(await this.database.query('SELECT 1 FROM go_imports LIMIT 1')).rowCount){
      const row=(await this.database.query('SELECT input_rate,output_rate FROM model_prices WHERE model_name=$1',[model])).rows[0];legacy={inputRate:Number(row?.input_rate??1),outputRate:Number(row?.output_rate??1)};
    }
    return snapshotFromOptions(options,model,group,userGroup,legacy);
  }
  /** @param snapshot 选定的快照。 @param input 完整出站上下文。 @returns 预算及必须入账的绑定快照。 */
  quote(snapshot:PriceSnapshot,input:QuoteInput){return quotePrice(snapshot,input);}
  /** @param snapshot 冻结快照。 @param usage 完整用量。 @returns 不修改余额的精确结算结果。 */
  charge(snapshot:PriceSnapshot,usage:PricingUsage){return chargePrice(snapshot,usage);}
  /** @param input 任务宿主验证后的模型、组、源码pin及计费事实/边界。 @returns 真实已注册插件的持久化任务预算；无元数据适配器时拒绝提交。 */
  async quoteTask(input:TaskQuoteInput):Promise<TaskPriceQuote>{
    const plugins=await this.pluginList();
    const plugin=plugins.find(item=>item.enabled&&item.key===input.pluginKey&&item.version===input.pluginVersion&&item.sourceHash===input.sourceHash&&(item.models.includes(input.mappedModel??'')||item.models.includes(input.model)));
    if(!plugin)throw new BadRequestException('Task plugin is not registered with this source pin');
    return quoteTaskFromOptions(await readGoOptions(this.database,this.secrets),input,plugin);
  }
  /** @param model 对外模型名。 @returns 目录与编辑器共用的有效价格描述，不要求该模型已配置可出站价。 */
  async describe(model:string){const options=await readGoOptions(this.database,this.secrets);return describePricing(pricingMaps(options),model,options.SelfUseModeEnabled==='true');}
  /** @param names 前端重复model查询，空表示全部配置模型及启用内置模型。 @returns 原版编辑器契约的快照，插件兼容性来自真实Schema。 */
  async config(names:string[]=[]){
    if(names.length>1000||names.some(name=>!name.trim()||name.length>256))throw new BadRequestException('Invalid pricing model list');
    const options=await readGoOptions(this.database,this.secrets),maps=pricingMaps(options),plugins=await this.pluginList();
    const enabled=(await this.database.query('SELECT DISTINCT unnest(models)AS model FROM channels WHERE status=1')).rows.map(row=>String(row.model));
    if(!names.length){
      const all=new Set<string>();for(const key of PRICING_KEYS)for(const name of Object.keys(maps[key]))all.add(key==='billing_setting.plugin_billing_expr'?name.slice(name.indexOf('::')+2):name);
      for(const model of enabled)if(Object.hasOwn(BUILTIN_EXPRESSIONS,model))all.add(model);names=[...all];
    }
    const entries=[...new Set(names)].sort().map(model=>{
      const description=describePricing(maps,model,options.SelfUseModeEnabled==='true'),overrides=(description.configured['billing_setting.plugin_billing_expr']??{})as Record<string,string>;
      const providers=plugins.filter(plugin=>plugin.enabled&&plugin.models.includes(model));
      const keys=[...new Set([...providers.map(plugin=>plugin.key),...Object.keys(overrides)])].sort();
      const variants=keys.map(key=>{
        const plugin=providers.find(item=>item.key===key),configured=overrides[key]??'',expression=configured||(description.effective['billing_setting.billing_mode']==='tiered_expr'?String(description.effective['billing_setting.billing_expr']??''):'');
        const schema=plugin?pluginSchema(plugin,model):{};
        return{plugin_key:key,plugin_name:plugin?.name??key,usage_schema:schema,configured,effective:expression,compatible:!!plugin&&compatiblePluginExpression(expression,schema,!!configured,plugin.relay),relay:!!plugin?.relay,stale:!plugin};
      });
      return{model_name:model,...description,...(variants.length?{plugin_variants:variants}:{})};
    });
    return{entries,options:Object.fromEntries(PRICING_KEYS.map(key=>[key,JSON.stringify(maps[key])])),empty_version:pricingVersion({})};
  }
  /** @returns 实际启用渠道/插件和已保存覆盖的定价问题，不伪造全兼容结果。 */
  async issues(){
    const plugins=await this.pluginList(),options=await readGoOptions(this.database,this.secrets),maps=pricingMaps(options);
    const served=(await this.database.query('SELECT DISTINCT unnest(models)AS model FROM channels WHERE status=1')).rows.map(row=>String(row.model));
    const names=new Set<string>(served.filter(model=>plugins.some(plugin=>plugin.enabled&&plugin.models.includes(model))));
    for(const name of Object.keys(maps['billing_setting.plugin_billing_expr']))names.add(name.slice(name.indexOf('::')+2));
    if(!names.size)return[];
    const snapshot=await this.config([...names]),issues:{model_name:string;plugin_key:string;plugin_name:string;reason:'unconfigured'|'incompatible'|'stale'}[]=[];
    for(const entry of snapshot.entries)for(const variant of entry.plugin_variants??[]){
      const installed=plugins.find(plugin=>plugin.key===variant.plugin_key);
      if(variant.stale&&installed&&!installed.enabled&&installed.models.includes(entry.model_name))continue;
      const perCall=Object.hasOwn(entry.effective,'ModelPrice')&&entry.effective['billing_setting.billing_mode']!=='tiered_expr';
      if(!variant.stale&&(!served.includes(entry.model_name)||variant.compatible||perCall&&!variant.configured))continue;
      issues.push({model_name:entry.model_name,plugin_key:variant.plugin_key,plugin_name:variant.plugin_name,reason:variant.stale?'stale':variant.effective&&!variant.effective.includes('fixed(')?'incompatible':'unconfigured'});
    }
    return issues;
  }
  /** @param model 待预览模型。 @param draft 完整前端草稿。 @returns 不落库的有效价格。 */
  async preview(model:string,draft:unknown){
    const options=await readGoOptions(this.database,this.secrets),maps=pricingMaps(options),previous=configuredPricing(maps,model);
    await this.validateDraft(model,draft,previous);replacePricing(maps,model,draft as PricingValues);
    const description=describePricing(maps,model,options.SelfUseModeEnabled==='true');return{effective:description.effective,cache_write_mode:description.cache_write_mode,billing_details:description.billing_details};
  }
  /** @param model 转换模型。 @param draft 完整旧价格草稿。 @returns 可审阅表达式或精确的不支持原因，不写库不请求上游。 */
  async convert(model:string,draft:unknown){
    const description=await this.preview(model,draft),effective=description.effective;
    if(effective['billing_setting.billing_mode']==='tiered_expr')return{...description,expression:effective['billing_setting.billing_expr']};
    if(Object.hasOwn(effective,'ModelPrice'))return{...description,expression:`tier("request", fixed(${effective.ModelPrice}))`};
    if(typeof effective.ModelRatio!=='number')return{...description,unsupported_reason:'Model input price is not configured'};
    // 基础文本和缓存换算按美元/百万token；涉及厂商绝对音频/图像请求规则另行给出不支持原因。
    if(/dall-e|gemini.*(?:audio|native)|imagen|sora|veo/iu.test(model))return{...description,unsupported_reason:'This model requires modality-specific request and usage pricing rules'};
    const base=multiply(decimal(effective.ModelRatio),decimal(2));
    /** @param ratio 分类倍率。 @returns 精确美元/百万token字面量。 */
    const price=(ratio:unknown)=>decimalLiteral(multiply(base,decimal(Number(ratio??1))));
    const terms=[`p * ${decimalLiteral(base)}`,`c * ${price(effective.CompletionRatio)}`,`cr * ${price(effective.CacheRatio)}`];
    if(description.cache_write_mode!=='none'){terms.push(`cc * ${price(effective.CreateCacheRatio)}`);if(description.cache_write_mode==='claude_ttl')terms.push(`cc1h * ${price(Number(effective.CreateCacheRatio)*1.6)}`);if(description.cache_write_mode==='openai_ttl')terms.push(`cc12h * ${price(Number(effective.CreateCacheRatio)*2)}`);}
    if(Number(effective.ImageRatio??1)!==1)terms.push(`img * ${price(effective.ImageRatio)}`);
    return{...description,expression:`tier("standard", ${terms.join(' + ')})`};
  }
  /** @param model 模型名。 @param draft 新草稿。 @param previous 锁内旧草稿。 @returns 完成Schema与语法校验。 */
  async validateDraft(model:string,draft:unknown,previous:PricingValues):Promise<void>{
    const plugins=await this.pluginList(),values=draft as PricingValues;
    // 只把已验证的真实Schema覆盖交给纯校验器；消失插件的完全未改旧覆盖可保留。
    const accepted=structuredClone(previous),overrides=values?.['billing_setting.plugin_billing_expr'];
    if(overrides&&typeof overrides==='object')for(const[key,expression]of Object.entries(overrides)){
      if(typeof expression!=='string')throw new BadRequestException('Invalid plugin billing expression');
      if((previous['billing_setting.plugin_billing_expr']as Record<string,string>|undefined)?.[key]===expression)continue;
      const plugin=plugins.find(item=>item.enabled&&item.key===key&&item.models.includes(model));
      if(!plugin||!compatiblePluginExpression(expression,pluginSchema(plugin,model)))throw new BadRequestException('Plugin pricing does not match an installed usage schema');
      (accepted['billing_setting.plugin_billing_expr']??={})as Record<string,string>;
      (accepted['billing_setting.plugin_billing_expr']as Record<string,string>)[key]=expression;
    }
    validatePricing(model,draft,accepted);
  }
  /** @param input 前端changes数组。 @returns 所有模型原子更新；任一CAS或校验失败均回滚。 */
  async update(input:unknown){
    if(!Array.isArray(input)||!input.length||input.length>1000)throw new BadRequestException('Select pricing changes before saving');
    const changes=input as {model_name:string;expected_version:string;pricing:unknown;reset?:boolean}[],names=new Set<string>();
    for(const change of changes){if(!change||typeof change.model_name!=='string'||!change.model_name.trim()||change.model_name.length>256||names.has(change.model_name))throw new BadRequestException('Invalid or duplicate pricing model');names.add(change.model_name);if(typeof change.expected_version!=='string'||!change.expected_version)throw new ConflictException('Model pricing changed; reload before saving');if(change.reset!==undefined&&typeof change.reset!=='boolean')throw new BadRequestException('Invalid pricing reset');}
    await this.database.transaction(async client=>{
      await client.query('SELECT pg_advisory_xact_lock($1)',[GO_OPTIONS_LOCK]);
      const options=await readGoOptions(client,this.secrets),maps=pricingMaps(options),defaults=pricingMaps({});
      for(const change of changes){
        const previous=configuredPricing(maps,change.model_name);
        if(pricingVersion(previous)!==change.expected_version)throw new ConflictException('Model pricing changed; reload before saving');
        const draft=change.reset?configuredPricing(defaults,change.model_name):change.pricing;
        await this.validateDraft(change.model_name,draft,previous);replacePricing(maps,change.model_name,draft as PricingValues);
      }
      await writeGoOptions(client,this.secrets,Object.fromEntries(PRICING_KEYS.map(key=>[key,JSON.stringify(maps[key])])));
    });
    return{updated_models:[...names]};
  }
}
