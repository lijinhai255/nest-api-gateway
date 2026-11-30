import {BadRequestException,ForbiddenException}from'@nestjs/common';
import type {SecretsService}from'../../common/secrets.service.js';
import type {SqlTransaction}from'../../infrastructure/database/database.types.js';
import {GO_OPTIONS_LOCK}from'../../infrastructure/settings/go-options.js';

/** 本地Go版本实际要求的条款版本，不创建额外确认流程。 */
export const PAYMENT_TERMS_VERSION='v1';
/** @param options 解密后的固定Go键。 @returns 仅confirmed=true且当前版本匹配时开放兑换/推广资金变更。 */
export function paymentComplianceConfirmed(options:Record<string,string>):boolean{return options['payment_setting.compliance_confirmed']==='true'&&options['payment_setting.compliance_terms_version']===PAYMENT_TERMS_VERSION;}
/**
 * 资金事务内共享锁读取既有Go gate，Root专用设置写入使用相同独占锁。
 * @param client 资金/发行操作正在使用的同一事务。
 * @param secrets 服务端密文解码，不把其它支付配置或私钥带进响应。
 * @returns gate通过时完成；缺失/关闭/版本不符403，损坏密文拒绝继续。
 */
export async function requirePaymentCompliance(client:SqlTransaction,secrets:SecretsService):Promise<void>{
 // keys只选择两个非secret布尔/版本设置，但数据库统一按密文读取。
 const keys=['payment_setting.compliance_confirmed','payment_setting.compliance_terms_version'];
 await client.query('SELECT pg_advisory_xact_lock_shared($1)',[GO_OPTIONS_LOCK]);
 const records=(await client.query('SELECT key,value FROM gateway_settings WHERE key=ANY($1::text[])',[keys.map(key=>`go.option.${key}`)])).rows,options:Record<string,string>={};
 for(const record of records){const wrapper=record.value as{ciphertext?:unknown};if(typeof wrapper?.ciphertext!=='string')throw new Error('Invalid payment setting encryption');options[String(record.key).slice('go.option.'.length)]=secrets.decrypt(wrapper.ciphertext);}
 if(!paymentComplianceConfirmed(options))throw new ForbiddenException('Payment, redemption and invitation rewards require the administrator’s current compliance confirmation');
}
/** @param keyword Go订单搜索输入，不自动添加通配符。 @returns !转义和受限%的LIKE图案；与原版sanitizeLikePattern一致。 */
export function topupSearchPattern(keyword:string):string {
 if(keyword.length>256)throw new BadRequestException('Search pattern is too long');
 // 原版只转义!和_，保留最多两个%的显式通配符；无%就是全匹配。
 const escaped=keyword.replaceAll('!','!!').replaceAll('_','!_'),wildcards=(escaped.match(/%/gu)??[]).length;
 if(escaped.includes('%%')||wildcards>2||wildcards>0&&Buffer.byteLength(escaped.replaceAll('%',''))<2)throw new BadRequestException('Invalid top-up search pattern');
 return escaped;
}
