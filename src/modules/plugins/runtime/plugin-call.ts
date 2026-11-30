import { BadRequestException } from '@nestjs/common';
/** PluginCall仅包含可序列化hook参数，不含Node宿主引用。 */
export interface PluginCall { /** 顶层导出函数；省略时inspect。 */ hook?:string; /** 显式对象成员。 */ member?:string; /** Go JSON实参。 */ args?:unknown[]; /** 隔离关键词表。 */ keywords?:Record<string,string[]> }
/** @param source 固定插件源码。 @param call 内部构造的hook参数。 @returns 完整有界JSON输入；错误不回显配置值。 */
export function serializeCall(source:string,call:PluginCall={}):string{
 if(typeof source!=='string'||!source.trim()||Buffer.byteLength(source)>8*1024*1024)throw new BadRequestException('Plugin source must be nonempty and at most 8 MiB');
 let input:string;try{input=JSON.stringify({source,...call});}catch{throw new BadRequestException('Plugin input must be serializable JSON');}
 if(Buffer.byteLength(input)>12*1024*1024)throw new BadRequestException('Plugin input exceeds limit');return input;
}
