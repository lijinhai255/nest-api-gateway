import addressparser from 'nodemailer/lib/addressparser';
import {BadRequestException,NotImplementedException} from '@nestjs/common';
import {BOOLEAN_SETTINGS,SETTING_DEFAULTS} from './settings.defaults.js';
import {resolveGroupPolicy} from '../../infrastructure/settings/group-policy.js';
import {PRICING_KEYS} from '../pricing/pricing.types.js';
import {configuredPricing,pricingMaps,validatePricing} from '../pricing/pricing.config.js';

/** 来源console_setting可用颜色，避免保存前端不能识别的样式。 */
const colors=new Set(['blue','green','cyan','purple','pink','red','orange','amber','yellow','lime','light-green','teal','light-blue','indigo','violet','grey','slate']);
/** 未接入宿主的开关不能通过通用设置伪装启用；专用配置入口另独立验证。 */
const specialized=new Set(['request_plugin_setting.instances','passkey.rp_id','passkey.legacy_rp_ids','passkey.origins','ResendKeyConfigured','CompletionRatioMeta']);
/** @param key 原Go配置名。 @returns 是否为不允许读回的凭证字段；正常PasswordLoginEnabled不属于秘密。 */
export function isSecretOption(key:string):boolean {return /(?:Token|Secret|Key|secret|api_key|private_key|Password|password)$/u.test(key);}
/** @param text HTTP状态配置字符串。 @returns 按Go排序、合并相邻区间的100..599集合，空表示不匹配任何状态。 */
export function parseStatusRanges(text:string):Array<[number,number]> {
  if(text.length>8192)throw new BadRequestException('Status rule list is too large');
  // ranges来自逗号（兼容中文逗号）分隔，所有比较都使用有界整数。
  const ranges:Array<[number,number]>=[];
  for(const part of text.replaceAll('，',',').split(',')) {
    const token=part.trim().replaceAll(' ','');if(!token)continue;
    const match=/^\+?(\d+)(?:-\+?(\d+))?$/u.exec(token);if(!match)throw new BadRequestException('Invalid HTTP status code rules');
    const start=Number(match[1]),end=Number(match[2]??match[1]);if(!Number.isInteger(start)||start<100||end>599||start>end)throw new BadRequestException('Invalid HTTP status code rules');
    ranges.push([start,end]);
  }
  ranges.sort((a,b)=>a[0]-b[0]||a[1]-b[1]);const merged:Array<[number,number]>=[];
  for(const range of ranges){const previous=merged.at(-1);if(previous&&range[0]<=previous[1]+1)previous[1]=Math.max(previous[1],range[1]);else merged.push([...range]);}
  return merged;
}
/** @param text 管理员JSON字符串。 @returns 普通对象图；数组/null/无效JSON不可作为设置映射。 */
function map(text:string):Record<string,unknown> {
  let parsed:unknown;try{parsed=JSON.parse(text);}catch{throw new BadRequestException('Invalid JSON setting');}
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new BadRequestException('Setting must be a JSON object');return parsed as Record<string,unknown>;
}
/** @param value 公开配置字段。 @param max UTF16字符上限，与Go utf16.Encode一致。 @returns 有界非空字符串。 */
function required(value:unknown,max:number):string {if(typeof value!=='string'||!value||value.length>max)throw new BadRequestException('Invalid public content field');return value;}
/** @param value 链接文本。 @returns 仅http(s)、无userinfo的合法URL；不在保存时发起网络请求。 */
function url(value:string):void {try{const parsed=new URL(value);if(!['http:','https:'].includes(parsed.protocol)||parsed.username||parsed.password)throw new Error();}catch{throw new BadRequestException('Invalid public URL');}}
/** @param text API列表中的路由/描述。 @returns 完成原Go危险内容检查；原始公告/FAQ仍保留文本内容。 */
function safeDescription(text:string):void {if(['<script','<iframe','javascript:','onload=','onerror=','onclick='].some(value=>text.toLowerCase().includes(value)))throw new BadRequestException('Disallowed public content');}
/** @param key 固定公开数组设置名。 @param text 待保存JSON。 @returns 按Go字段与UTF16边界验证完成，保存原JSON以保留额外兼容字段。 */
function consoleData(key:string,text:string):void {
  if(!text)return;let data:unknown;try{data=JSON.parse(text);}catch{throw new BadRequestException('Invalid public settings JSON');}
  const limit=key.endsWith('api_info')?50:key.endsWith('uptime_kuma_groups')?20:100;
  if(!Array.isArray(data)||data.length>limit)throw new BadRequestException('Invalid public settings array');
  const categories=new Set<string>();
  for(const value of data){
    if(!value||typeof value!=='object'||Array.isArray(value))throw new BadRequestException('Invalid public item');const row=value as Record<string,unknown>;
    if(key.endsWith('api_info')){url(required(row.url,500));safeDescription(required(row.route,100));safeDescription(required(row.description,200));if(typeof row.color!=='string'||!colors.has(row.color))throw new BadRequestException('Invalid API info color');}
    else if(key.endsWith('announcements')){required(row.content,500);const date=required(row.publishDate,100);if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u.test(date)||!Number.isFinite(Date.parse(date)))throw new BadRequestException('Invalid announcement date');if(typeof row.type==='string'&&!['default','ongoing','success','warning','error'].includes(row.type))throw new BadRequestException('Invalid announcement type');if(typeof row.extra==='string'&&row.extra.length>100)throw new BadRequestException('Announcement note is too long');}
    else if(key.endsWith('faq')){required(row.question,200);required(row.answer,1000);}
    else{const category=required(row.categoryName,50);if(categories.has(category))throw new BadRequestException('Duplicate monitoring category');categories.add(category);url(required(row.url,500));const slug=required(row.slug,100);if(!/^[a-zA-Z0-9_-]+$/u.test(slug))throw new BadRequestException('Invalid monitoring slug');if(typeof row.description==='string'){if(row.description.length>200)throw new BadRequestException('Monitoring description is too long');safeDescription(row.description);}}
  }
}
/**
 * 复用已移植定价引擎校验整个选项变更，不接受通用PUT绕过模型字段类型或表达式限制。
 * @param key PRICING_KEYS中的完整设置名。
 * @param text 新JSON图。
 * @param options 已解密当前设置快照。
 * @returns 全部受影响模型通过后完成；无数据库副作用。
 */
function priceMap(key:string,text:string,options:Record<string,string>):void {
  const changed=map(text);if(key==='billing_setting.plugin_billing_expr'&&Object.keys(changed).some(name=>!/^[-_a-zA-Z0-9]{1,30}::[^\r\n]+$/u.test(name)))throw new BadRequestException('Invalid plugin billing expression key');if(Object.keys(changed).length>20000)throw new BadRequestException('Too many model prices');
  const before=pricingMaps(options),after=pricingMaps({...options,[key]:text});
  const names=new Set([...Object.keys(before[key]??{}),...Object.keys(changed)].map(name=>key==='billing_setting.plugin_billing_expr'?name.slice(name.indexOf('::')+2):name));
  for(const name of names){if(!name||name.length>256)throw new BadRequestException('Invalid pricing model name');const draft=configuredPricing(after,name),previous=configuredPricing(before,name);validatePricing(name,draft,key==='billing_setting.plugin_billing_expr'?{...previous,[key]:draft[key]}:previous);}
}
/**
 * 验证一个Go通用选项；只返回已验证字符串，调用方在设置锁内持久化和审计。
 * @param key HTTP请求中的配置名。
 * @param input 原Go允许的string/boolean/number值。
 * @param options 当前解密配置，用于分组/价格交叉验证。
 * @returns 保留原JSON格式的字符串值，拒绝未知/专用/尚未支持的能力。
 */
export function normalizeOption(key:string,input:unknown,options:Record<string,string>):string {
  if(!key||key.length>256||key.startsWith('payment_setting.compliance_')||specialized.has(key))throw new BadRequestException('Use the dedicated settings operation');
  if(!Object.hasOwn(SETTING_DEFAULTS,key)&&!PRICING_KEYS.includes(key as typeof PRICING_KEYS[number]))throw new NotImplementedException('This setting is not implemented');
  if(!['string','boolean','number'].includes(typeof input)||typeof input==='number'&&!Number.isFinite(input))throw new BadRequestException('Invalid setting value');
  let value=String(input);if(Buffer.byteLength(value)>2*1024*1024)throw new BadRequestException('Setting value exceeds limit');
  if(BOOLEAN_SETTINGS.has(key)&&!['true','false'].includes(value))throw new BadRequestException('Boolean setting must be true or false');
  // 配置草稿不触发外部请求；启用时必须有本宿主实际必需的两项凭证。
  if(key==='GitHubOAuthEnabled'&&value==='true'&&(!options.GitHubClientId||!options.GitHubClientSecret))throw new BadRequestException('GitHub Client ID and Client Secret are required');
  if(key==='QuotaPerUnit'&&value!=='500000')throw new NotImplementedException('Variable accounting units are not implemented');
  if(['SMTPPort','log_setting.max_range_days','MinTopUp','QuotaForNewUser','QuotaForInviter','QuotaForInvitee'].includes(key)){
    const number=Number(value);if(!/^[+-]?\d+$/u.test(value)||!Number.isSafeInteger(number)||number<(['SMTPPort','log_setting.max_range_days','MinTopUp'].includes(key)?1:0)||key==='SMTPPort'&&number>65535)throw new BadRequestException('Invalid integer setting');
    value=String(number);
    // 两种邀请奖励沿用Go启用门控；基础注册额度独立，不要求支付声明。
    if(['QuotaForInviter','QuotaForInvitee'].includes(key)&&number>0&&(options['payment_setting.compliance_confirmed']!=='true'||options['payment_setting.compliance_terms_version']!=='v1'))throw new BadRequestException('Invitation rewards require current payment compliance confirmation');
  }
  if(['USDExchangeRate','Price','general_setting.custom_currency_exchange_rate'].includes(key)){const number=Number(value);if(!value.trim()||!Number.isFinite(number)||number<=0)throw new BadRequestException('Exchange rate must be positive');}
  if(key==='EmailProvider'&&!['smtp','resend'].includes(value))throw new BadRequestException('Unknown email provider');
  if(['EmailProvider','ResendApiKey','ResendFrom'].includes(key)){
    // next是本次候选组合；草稿不发信，只有当前方法为resend才必须具备完整可发送配置。
    const next={...options,[key]:value};
    if(next.EmailProvider==='resend'){
      if(!next.ResendApiKey?.trim()||/[\r\n\0]/u.test(next.ResendApiKey))throw new BadRequestException('Resend API key is not configured or invalid');
      const sender=next.ResendFrom??'',parsed=addressparser(sender.trim()),address=parsed[0];
      if(/[\r\n\0]/u.test(sender)||parsed.length!==1||!address||address.group||!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u.test(address.address))throw new BadRequestException('Resend sender address is not configured or invalid');
    }
  }
  if(key==='ServerAddress'&&value){url(value);const parsed=new URL(value);if(parsed.search||parsed.hash)throw new BadRequestException('Server address cannot contain query or fragment');}
  if(key==='Logo'&&value&&!value.startsWith('/'))url(value);
  if(key==='general_setting.docs_link'&&value)url(value);
  if(key==='general_setting.quota_display_type'&&!['USD','CNY','TOKENS','CUSTOM'].includes(value))throw new BadRequestException('Invalid currency display type');
  if(key==='AutomaticDisableStatusCodes')parseStatusRanges(value);
  if(['GroupRatio','GroupGroupRatio','UserUsableGroups','group_ratio_setting.group_special_usable_group','AutoGroups'].includes(key)){
    try{
      const next={...options,[key]:value};resolveGroupPolicy(next,'');
      // 所有嵌套组都验证，匿名策略不会访问用户专属覆盖，不能仅验证匿名分支。
      for(const name of ['GroupGroupRatio','group_ratio_setting.group_special_usable_group'])for(const [group,overrides] of Object.entries(map(next[name]??'{}'))){
        if(!overrides||typeof overrides!=='object'||Array.isArray(overrides))throw new Error('Invalid nested group policy');
        for(const raw of Object.values(overrides))if(name==='GroupGroupRatio'?(typeof raw!=='number'||!Number.isFinite(raw)||raw<0):typeof raw!=='string')throw new Error('Invalid nested group value');
        resolveGroupPolicy(next,group);
      }
    }catch{throw new BadRequestException('Invalid group settings');}
  }
  if(['HeaderNavModules','SidebarModulesAdmin'].includes(key))map(value);
  if(key.startsWith('console_setting.')&&!key.endsWith('_enabled'))consoleData(key,value);
  if(key==='console_setting.uptime_kuma_enabled'&&value==='true')throw new NotImplementedException('The monitoring source is not connected');
  if(key==='payment_setting.amount_options'){let amounts:unknown;try{amounts=JSON.parse(value);}catch{throw new BadRequestException('Invalid payment amounts');}if(!Array.isArray(amounts)||amounts.length>100||amounts.some(amount=>!Number.isSafeInteger(amount)||amount<=0))throw new BadRequestException('Invalid payment amounts');}
  if(key==='payment_setting.amount_discount')for(const [amount,discount]of Object.entries(map(value)))if(!/^\d+$/u.test(amount)||Number(amount)<=0||typeof discount!=='number'||!Number.isFinite(discount)||discount<=0)throw new BadRequestException('Invalid payment discount');
  if(PRICING_KEYS.includes(key as typeof PRICING_KEYS[number]))priceMap(key,value,options);
  return value;
}
