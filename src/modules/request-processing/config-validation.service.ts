import { Injectable } from '@nestjs/common';
import { object, type Input } from '../../common/input.js';
import { PluginEngineService } from '../plugins/runtime/plugin-engine.service.js';
import type { PluginVersion } from '../plugins/plugin.types.js';

/** schemaValidator在QuickJS内执行不受信任pattern，防止Node主线程正则拒绝服务。 */
const schemaValidator = `
export function validate(schema, config) {
 const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
 const same = value => Array.isArray(value) ? '['+value.map(same).join(',')+']' : isObject(value) ? '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+same(value[key])).join(',')+'}' : JSON.stringify(value);
 function check(field, value, depth) {
  if (depth > 64 || !isObject(field)) throw new Error('Invalid schema depth');
  if (field.enum && (!Array.isArray(field.enum) || !field.enum.some(item => same(item) === same(value)))) throw new Error('Invalid enum');
  switch(field.type) {
   case 'string': if(typeof value !== 'string') throw new Error('Expected string'); const length = [...value].length; if(field.minLength !== undefined && length < field.minLength || field.maxLength !== undefined && length > field.maxLength || field.pattern !== undefined && !new RegExp(field.pattern).test(value)) throw new Error('Invalid string'); if(field.format === 'url' && value && (!/^https?:\\/\\/[^\\s/?#@]+(?:[^#]*)$/.test(value) || value.includes('#'))) throw new Error('Invalid URL'); break;
   case 'integer': if(!Number.isSafeInteger(value)) throw new Error('Expected safe integer');
   case 'number': if(typeof value !== 'number' || !Number.isFinite(value) || field.minimum !== undefined && value < field.minimum || field.maximum !== undefined && value > field.maximum) throw new Error('Invalid number'); break;
   case 'boolean': if(typeof value !== 'boolean') throw new Error('Expected boolean'); break;
   case 'array': if(!Array.isArray(value) || field.minItems !== undefined && value.length < field.minItems || field.maxItems !== undefined && value.length > field.maxItems) throw new Error('Invalid array'); value = value.map(item=>field.items ? check(field.items,item,depth+1) : item); if(field.uniqueItems && new Set(value.map(same)).size !== value.length) throw new Error('Duplicate array item'); break;
   case 'object': if(!isObject(value)) throw new Error('Expected object'); const output = Object.create(null); if(field.properties) { for(const key of Object.keys(value)) if(!Object.hasOwn(field.properties,key)) throw new Error('Unknown config property'); for(const [key,child] of Object.entries(field.properties)) { if(Object.hasOwn(value,key)) output[key]=check(child,value[key],depth+1); else if(Object.hasOwn(child,'default')) output[key]=check(child,JSON.parse(JSON.stringify(child.default)),depth+1); else if((field.required||[]).includes(key)) throw new Error('Missing required config property'); } } else if(field.additionalProperties) { for(const[key,item]of Object.entries(value)) output[key]=check(field.additionalProperties,item,depth+1); } else { for(const[key,item]of Object.entries(value)) output[key]=item; } value=output; break;
   default: throw new Error('Unsupported config type');
  }
  return value;
 }
 if(!isObject(config)) throw new Error('Expected config object');
 if(!schema) { if(Object.keys(config).length) throw new Error('Plugin takes no config'); return {}; }
 return check(schema,config,0);
}
`;

/** schema默认值和插件自校验共享真实有界执行器，绝不将插件异常文本带回日志。 */
@Injectable()
export class ConfigValidationService {
 /** @param engine QuickJS独立进程。 */ constructor(private readonly engine: PluginEngineService) {}
 /** @param plugin 实际启用版本。 @param config root原始配置。 @returns 应用默认值后并通过validateConfig的对象。 */
 async validate(plugin: PluginVersion, config: unknown): Promise<Input> { const value = object(await this.engine.execute(schemaValidator, { hook: 'validate', args: [plugin.meta.configSchema ?? null, config ?? {}] })); const view = this.view(plugin, value); if (plugin.hooks.includes('validateConfig')) await this.engine.execute(plugin.source, { hook: 'validateConfig', args: [view.config], keywords: view.keywords }); return value; }
 /** @param plugin 实际编译清单。 @param input 已验证原始配置。 @returns Go关键词字段的count/longest视图及解释器隔离词表。 */
 view(plugin: PluginVersion, input: Input): { config: Input; keywords: Record<string, string[]> } {
  const config = structuredClone(input); const keywords: Record<string, string[]> = {};
  const schema = plugin.meta.configSchema as { properties?: Record<string, { format?: string }> } | undefined;
  for (const [key, field] of Object.entries(schema?.properties ?? {})) if (field.format === 'keywords') { const words = typeof config[key] === 'string' ? [...new Set(config[key].split(/\r?\n/u).map((word) => word.trim()).filter(Boolean))] : []; keywords[key] = words; config[key] = { count: words.length, longest: words.reduce((length, word) => Math.max(length, word.length), 0) }; }
  return { config, keywords };
 }
}
