import {Global,Injectable,Module} from '@nestjs/common';
import {PluginsModule} from '../plugins/plugins.module.js';
import {PluginRegistryService} from '../plugins/plugin-registry.service.js';
import {readGoOptions} from '../../infrastructure/settings/go-options.js';
import {PRICING_PLUGIN_SOURCE,type PricingPlugin,type PricingPluginSource,type UsageSchema} from './pricing.plugins.js';
/** 只读映射实际执行版本，定价永不把仅有清单的厂商/任务当作已注册宿主。 */
@Injectable()
export class RuntimePluginSource implements PricingPluginSource {
 /** @param registry 已编译工厂与真实宿主支持检查，不执行生成。 */
 constructor(private readonly registry:PluginRegistryService){}
 /** @returns 启用源码pin与真实Schema；已停用记录保留enabled=false供问题列表识别。 */
 async list():Promise<PricingPlugin[]>{
  // options是同一次读取的全局开关，rows是目录，result只保留实际任务宿主支持的版本。
  const options=await readGoOptions(this.registry.database,this.registry.secrets),rows=await this.registry.list(),result:PricingPlugin[]=[];
  for(const row of rows){
   // key来自注册目录，effective是启用版本，plugin在停用时只用于识别旧覆盖，parts反映当前实际宿主。
   const key=String(row.meta.key),effective=await this.registry.effective(key,options),plugin=effective??await this.registry.get(key),parts=this.registry.availableParts(plugin,options);
   // task宿主才允许提供任务计费元数据；纯transform不虚构relay计费能力。
   if(!this.registry.availableParts(plugin,{...options,TaskPluginEnabled:'true'}).task)continue;
   // meta/schema均来自实际编译清单，不从请求体或静态展示目录捏造计费事实。
   const meta=plugin.meta,schema=meta.usageSchema;
   result.push({key,name:typeof meta.name==='string'?meta.name:key,version:plugin.version,sourceHash:plugin.source_hash,models:Array.isArray(meta.models)?meta.models.filter((name):name is string=>typeof name==='string'):[],enabled:Boolean(effective&&parts.task),relay:false,usageSchema:schema&&typeof schema==='object'&&!Array.isArray(schema)?schema as UsageSchema:{},completionUsageRequired:plugin.hooks.includes('extractUsageOnComplete')});
  }
  return result;
 }
}
/** API与Worker共同注入适配器，Pricing保持可独立测试且无插件循环依赖。 */
@Global()
@Module({imports:[PluginsModule],providers:[RuntimePluginSource,{provide:PRICING_PLUGIN_SOURCE,useExisting:RuntimePluginSource}],exports:[PRICING_PLUGIN_SOURCE,RuntimePluginSource]})
export class RuntimePluginSourceModule{}
