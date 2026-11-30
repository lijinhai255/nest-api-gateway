import {githubConfigured} from '../oauth/github-policy.js';
import {defaultRegistrationTokenSupported} from '../recovery/default-registration-token.js';
import {BadRequestException,ConflictException,ForbiddenException,Injectable,UnauthorizedException} from '@nestjs/common';
import {createHash} from 'node:crypto';
import type {Request} from 'express';
import {keyHash} from '../../common/secrets.service.js';
import {DatabaseService} from '../../infrastructure/database/database.service.js';
import {SecretsService} from '../../common/secrets.service.js';
import {GO_OPTIONS_LOCK,readGoOptions,writeGoOptions} from '../../infrastructure/settings/go-options.js';
import {AuthService} from '../auth/auth.service.js';
import type {AuthContext} from '../auth/auth.types.js';
import {BUILTIN_EXPRESSIONS,completionRatio,configuredPricing,describePricing,matchingModel,pricingMaps} from '../pricing/pricing.config.js';
import {PricingService} from '../pricing/pricing.service.js';
import {PRICING_KEYS} from '../pricing/pricing.types.js';
import {SETTING_DEFAULTS} from './settings.defaults.js';
import {capabilitySidebar} from './public-content.js';
import {isSecretOption,normalizeOption} from './settings.validation.js';

/** @param values 当前完整配置。 @returns 只向已授权root提供的CAS摘要，不返回凭证明文。 */
function version(values:Record<string,string>):string {return createHash('sha256').update(JSON.stringify(Object.keys(values).sort().map(key=>[key,values[key]]))).digest('hex');}
/** @param value Go HeaderNav模块布尔兼容值。 @param fallback 缺省策略。 @returns Go允许的boolean/string/0/1解析值。 */
function flag(value:unknown,fallback:boolean):boolean {if(typeof value==='string')value=value.trim().toLowerCase();if(typeof value==='boolean')return value;if(value===1||value==='1'||value==='true')return true;if(value===0||value==='0'||value==='false')return false;return fallback;}
/** 持久化站点设置；身份锁、加密写入和去敏审计在同一事务完成。 */
@Injectable()
export class SettingsService {
 /** @param database 唯一数据库。 @param secrets 设置加密器。 @param auth 实时会话/PAT权限检查器。 @param pricing 与实际结算共用的价格/插件Schema校验器。 */
 constructor(private readonly database:DatabaseService,private readonly secrets:SecretsService,private readonly auth:AuthService,private readonly pricing:PricingService){}
 /** @returns 已解密配置与已接入默认值；仅服务内部使用。 */
 async options():Promise<Record<string,string>> {return {...SETTING_DEFAULTS,...await readGoOptions(this.database,this.secrets)};}
 /** @returns 原Go key/value数组、有效定价派生值和受保护CAS版本。 */
 async list(){
  // options是已解密内部快照，maps是实际费率图，values只累积允许root读回的字段。
  const options=await this.options(),maps=pricingMaps(options),values:Record<string,string>={};
  for(const key of Object.keys(SETTING_DEFAULTS))if(!isSecretOption(key))values[key]=options[key];
  for(const key of PRICING_KEYS)values[key]=JSON.stringify(maps[key]);
  // builtin只在其有效计费模式仍为expr时投影，不能覆盖管理员明确指定的倍率/按次价。
  // modes/expressions是返回编辑器的有效内置价格图，不写回或改变保存草稿。
  const modes={...maps['billing_setting.billing_mode']},expressions={...maps['billing_setting.billing_expr']};
  for(const model of Object.keys(BUILTIN_EXPRESSIONS)){const effective=describePricing(maps,model).effective;if(effective['billing_setting.billing_mode']==='tiered_expr'){modes[model]='tiered_expr';expressions[model]=effective['billing_setting.billing_expr'];}}
  values['billing_setting.billing_mode']=JSON.stringify(modes);values['billing_setting.billing_expr']=JSON.stringify(expressions);
  // models是原版八类费率中的模型并集；alias使用与实际报价一致的规范匹配名。
  const models=new Set(PRICING_KEYS.slice(0,8).flatMap(key=>Object.keys(maps[key])));
  values.CompletionRatioMeta=JSON.stringify(Object.fromEntries([...models].map(model=>{const alias=matchingModel(model);return[model,{ratio:completionRatio(alias,maps.CompletionRatio[alias] as number|undefined),locked:completionRatio(alias,0)===completionRatio(alias,1)}];})));
  values.ResendKeyConfigured=String(Boolean(options.ResendApiKey.trim()));
  return {version:version(options),data:Object.entries(values).map(([key,value])=>({key,value}))};
 }
 /** @param req root请求。 @param body key/value及可选if_version。 @returns 原子提交后完成；未知能力明确失败。 */
 async update(req:Request,body:Record<string,unknown>):Promise<void> {
  // identity来自实时root认证，body只接受已知配置名和标量值。
  const identity=await this.auth.requireRoot(req);if(typeof body.key!=='string')throw new BadRequestException('Setting key is required');
  await this.database.transaction(async client=>{
   await client.query('SELECT pg_advisory_xact_lock($1)',[GO_OPTIONS_LOCK]);const actor=await this.auth.assertSecurityActor(client,identity);if(Number(actor.role)!==100)throw new ForbiddenException('Root permission required');
   // saved保留原始存储覆盖，options加入默认值供一致的CAS和验证使用。
   const saved=await readGoOptions(client,this.secrets),options={...SETTING_DEFAULTS,...saved};
   if(body.if_version!==undefined&&(typeof body.if_version!=='string'||body.if_version!==version(options)))throw new ConflictException('Settings changed; reload before saving');
   // key/value由纯校验器验证；涉及插件费率时还必须验证真实宿主Schema。
   const key=body.key as string,value=normalizeOption(key,body.value,options);
   if(PRICING_KEYS.includes(key as typeof PRICING_KEYS[number])){
    // before/after分别是事务内旧/新价格图；names只覆盖本次受影响的规范模型名。
    const before=pricingMaps(options),after=pricingMaps({...options,[key]:value}),names=new Set([...Object.keys(before[key]??{}),...Object.keys(after[key]??{})].map(name=>key==='billing_setting.plugin_billing_expr'?name.slice(name.indexOf('::')+2):name));
    for(const model of names)await this.pricing.validateDraft(model,configuredPricing(after,model),configuredPricing(before,model));
   }
   await writeGoOptions(client,this.secrets,{[key]:value});
   await client.query("INSERT INTO security_audit_events(user_id,event_key,params_json) VALUES($1,'system.option_update',$2::jsonb)",[identity.user.id,JSON.stringify({key,secret:isSecretOption(key)})]);
  });
 }
 /** @param req 浏览器root会话，PAT明确不支持此源Go操作。 @param confirmed 原版确认字段。 @returns 五项v1状态及审计原子完成。 */
 async confirmPayments(req:Request,confirmed:unknown):Promise<void> {
  // identity必须是真实root浏览器会话；PAT即使持有option:write也不能代确认。
  const identity=await this.auth.requireRoot(req);if(identity.credentialKind==='access_token')throw new ForbiddenException('A dashboard login session is required');if(confirmed!==true)throw new BadRequestException('Payment compliance confirmation is required');
  await this.database.transaction(async client=>{
   await client.query('SELECT pg_advisory_xact_lock($1)',[GO_OPTIONS_LOCK]);const actor=await this.auth.assertSecurityActor(client,identity);if(Number(actor.role)!==100)throw new ForbiddenException('Root permission required');
   await writeGoOptions(client,this.secrets,{'payment_setting.compliance_confirmed':'true','payment_setting.compliance_terms_version':'v1','payment_setting.compliance_confirmed_at':String(Math.floor(Date.now()/1000)),'payment_setting.compliance_confirmed_by':String(identity.user.id),'payment_setting.compliance_confirmed_ip':(req.ip??'').slice(0,128)});
   await client.query("INSERT INTO security_audit_events(user_id,event_key,params_json)VALUES($1,'system.payment_compliance_confirmed',$2::jsonb)",[identity.user.id,JSON.stringify({terms_version:'v1'})]);
  });
 }
 /** @param req 价格页或性能入口请求。 @param mode 原Go两个中间件的不同disabled语义。 @returns 可选真实身份，匿名只获得公共组。 */
 async headerContext(req:Request,mode:'square'|'perf'):Promise<AuthContext|undefined>{
  // options来自当前库，entry只读取pricing模块原始配置；坏JSON使用Go公开缺省策略。
  const options=await this.options();let entry:unknown;try{const all:unknown=JSON.parse(options.HeaderNavModules);if(all&&typeof all==='object'&&!Array.isArray(all))entry=(all as Record<string,unknown>).pricing;}catch{/* 原Go损坏HeaderNav仍使用公开默认。 */}
  // config支持对象格式；enabled控制价格广场可见性，required控制是否必须登录。
  const config=entry&&typeof entry==='object'&&!Array.isArray(entry)?entry as Record<string,unknown>:undefined;
  const enabled=flag(config?.enabled??entry,true),required=flag(config?.requireAuth,false);
  if(mode==='square'&&!enabled){if(req.headers.authorization)return this.auth.requireRoot(req);throw new ForbiddenException('Pricing module is disabled');}
  if(required||mode==='perf'&&!enabled)return this.auth.requireUser(req);
  if(!req.headers.authorization)return undefined;
  if(/^Bearer [A-Za-z0-9_-]{43}$/u.test(req.headers.authorization))return this.auth.requireUser(req);
  if(!req.headers.authorization.startsWith('Bearer nap_'))return undefined;
  // known只查询PAT到期事实；未知opaque可匿名，但已知过期凭证必须保留Go401。
  const raw=req.headers.authorization.slice(7),known=/^nap_[A-Za-z0-9]{43}$/u.test(raw)?(await this.database.query('SELECT expires_at FROM user_access_tokens WHERE token_hash=$1',[keyHash(raw)])).rows[0]:undefined;
  /** @returns 初次分类及边界秒重验已知PAT过期；不吞掉该身份错误。 */
  const assertExpiry=()=>{if(known&&Number(known.expires_at)!==0&&Number(known.expires_at)<=Math.floor(Date.now()/1000))throw new UnauthorizedException({code:'ACCESS_TOKEN_EXPIRED',message:'Unauthorized, the access token has expired'});};
  assertExpiry();
  try{return await this.auth.requireUser(req);}catch(error){assertExpiry();const status=error&&typeof error==='object'&&'getStatus'in error?(error as {getStatus():number}).getStatus():0;if(status===401||status===403)return undefined;throw error;}
 }
 /** @param key 已固定的公开内容选项名。 @returns 原内容，不回传其余设置或秘密。 */
 async content(key:string):Promise<string>{return(await this.options())[key]??'';}
 /** @returns 明确已装配的公开能力与显示配置；配置存在不代表未实现宿主可用。 */
 async status(){
  // options仅用于白名单投影；bool严格识别Go的true值，未实现能力单独保持关闭。
  const options=await this.options(),bool=(key:string)=>options[key]==='true';
  // 已验证公开数组才交前端map使用；关闭时省略，与Go原status数据类型相同。
  const publicArray=(key:string):unknown[]=>{
   // value是公开数组原JSON；fields为原Go输出字段，rows过滤未知属性并供前端直接map。
   let value:unknown;try{value=JSON.parse(options[key]||'[]');}catch{return [];}if(!Array.isArray(value))return [];
   const fields=key.endsWith('api_info')?['url','route','description','color']:key.endsWith('faq')?['question','answer']:['content','publishDate','type','extra'];
   const rows=value.map(row=>Object.fromEntries(fields.filter(field=>row&&Object.hasOwn(row,field)).map(field=>[field,(row as Record<string,unknown>)[field]])));
   return key.endsWith('announcements')?rows.sort((a,b)=>Date.parse(String(b.publishDate))-Date.parse(String(a.publishDate))):rows;
  };
  return {
   system_name:options.SystemName,logo:options.Logo,version:'0.3.0-compat-preview',start_time:Math.floor(Date.now()/1000-process.uptime()),
   footer_html:options.Footer+(process.env.PUBLIC_FOOTER_HTML??''),server_address:options.ServerAddress,
   password_login_enabled:bool('PasswordLoginEnabled'),password_login_encryption_enabled:false,
   register_enabled:bool('RegisterEnabled')&&options.TurnstileCheckEnabled!=='true'&&defaultRegistrationTokenSupported(options,['1','true','TRUE','True','t','T'].includes(process.env.GENERATE_DEFAULT_TOKEN??'false')),password_register_enabled:bool('PasswordRegisterEnabled'),email_verification:bool('EmailVerificationEnabled'),oauth_register_enabled:githubConfigured(options)&&bool('RegisterEnabled'),
   github_oauth:githubConfigured(options),github_client_id:options.GitHubClientId,discord_oauth:false,oidc_enabled:false,linuxdo_oauth:false,telegram_oauth:false,wechat_login:false,passkey_login:false,turnstile_check:false,custom_oauth_providers:[],
   // DemoSiteEnabled在本Go基线仅供页脚署名；不是安全只读模式。
   demo_site_enabled:bool('DemoSiteEnabled'),self_use_mode_enabled:bool('SelfUseModeEnabled'),default_use_auto_group:bool('DefaultUseAutoGroup'),
   api_info_enabled:bool('console_setting.api_info_enabled'),announcements_enabled:bool('console_setting.announcements_enabled'),faq_enabled:bool('console_setting.faq_enabled'),uptime_kuma_enabled:false,
   ...(bool('console_setting.api_info_enabled')?{api_info:publicArray('console_setting.api_info')}:{ }),...(bool('console_setting.announcements_enabled')?{announcements:publicArray('console_setting.announcements')}:{ }),...(bool('console_setting.faq_enabled')?{faq:publicArray('console_setting.faq')}:{ }),
   log_export_enabled:bool('log_setting.user_export_enabled'),log_max_range_days:Number(options['log_setting.max_range_days']),
   quota_per_unit:500000,display_in_currency:options['general_setting.quota_display_type']!=='TOKENS',quota_display_type:options['general_setting.quota_display_type'],usd_exchange_rate:Number(options.USDExchangeRate),
   custom_currency_symbol:options['general_setting.custom_currency_symbol'],custom_currency_exchange_rate:Number(options['general_setting.custom_currency_exchange_rate']),
   HeaderNavModules:options.HeaderNavModules,SidebarModulesAdmin:capabilitySidebar(options.SidebarModulesAdmin),
   price:Number(options.Price),docs_link:options['general_setting.docs_link'],user_agreement_enabled:Boolean(options['legal.user_agreement']),privacy_policy_enabled:Boolean(options['legal.privacy_policy']),
  };
 }
}
