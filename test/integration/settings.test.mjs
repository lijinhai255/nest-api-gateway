import 'reflect-metadata';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {Pool} from 'pg';
import {NestFactory} from '@nestjs/core';
import {Module} from '@nestjs/common';
/** 随机schema内用真实HTTP验证设置、身份、加密、事务和公开发现。 */
test('system settings persist real Go options and enforce current authorization',async suite=>{
 const root=process.env.SETTINGS_TEST_DIST??'../../dist';
 const {SettingsModule}=await import(`${root}/modules/settings/settings.module.js`).catch(()=>({}));assert.equal(typeof SettingsModule,'function','missing real settings module');
 const source=process.env.DATABASE_URL;assert.ok(source);const admin=new Pool({connectionString:source}),schema=`settings_${randomUUID().replaceAll('-','')}`;await admin.query(`CREATE SCHEMA "${schema}"`);
 const scoped=new URL(source);scoped.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=scoped.href;process.env.PUBLIC_ORIGIN='http://127.0.0.1:5173';process.env.ENCRYPTION_KEY??='aa'.repeat(32);
 const {DatabaseService}=await import(`${root}/infrastructure/database/database.service.js`),{AuthService}=await import(`${root}/modules/auth/auth.service.js`),{ApiErrorFilter}=await import(`${root}/common/api-error.filter.js`),{SettingsService}=await import(`${root}/modules/settings/settings.service.js`);
 const {RuntimePluginSourceModule}=await import(`${root}/modules/pricing/runtime-plugin-source.module.js`),{TaskRuntimeModule}=await import(`${root}/modules/task-runtime/task-runtime.module.js`);
 const {ModelsModule}=await import(`${root}/modules/models/models.module.js`),{ObservabilityModule}=await import(`${root}/modules/observability/observability.module.js`);
 class FixtureModule{}Module({imports:[SettingsModule,RuntimePluginSourceModule,TaskRuntimeModule,ModelsModule,ObservabilityModule]})(FixtureModule);
 const app=await NestFactory.create(FixtureModule,{logger:false});app.useGlobalFilters(new ApiErrorFilter());
 try{
  await app.listen(0,'127.0.0.1');const origin=await app.getUrl(),db=app.get(DatabaseService),auth=app.get(AuthService),settings=app.get(SettingsService);let token;
  const req=async(path,{method='GET',body,authToken=token,headers={}}={})=>{const response=await fetch(origin+path,{method,headers:{'content-type':'application/json',...(authToken?{authorization:`Bearer ${authToken}`}:{ }),...headers},body:body===undefined?undefined:JSON.stringify(body)});return{status:response.status,headers:response.headers,body:response.status===304?undefined:await response.json()};};
  const password='Settings fixture passphrase!';await req('/api/setup',{method:'POST',body:{username:'root',password,confirmPassword:password}});token=(await req('/api/user/login',{method:'POST',body:{username:'root',password}})).body.data.access_token;
  const put=(key,value,extra={})=>req('/api/option/',{method:'PUT',body:{key,value,...extra}});
  await suite.test('root settings values are encrypted, credentials hidden, CAS prevents stale mutation',async()=>{
   assert.equal((await req('/api/option/',{authToken:null})).status,401);
   const initial=await req('/api/option/');assert.equal(initial.status,200);assert.ok(initial.headers.get('etag'));
   assert.equal((await put('SystemName','Fixture gateway',{if_version:initial.headers.get('etag').replaceAll('"','')})).status,200);
   assert.equal((await put('SystemName','stale',{if_version:initial.headers.get('etag').replaceAll('"','')})).status,409);
   assert.equal((await put('SMTPToken','fixture-smtp-secret')).status,200);assert.equal((await put('ResendApiKey','fixture-resend-secret')).status,200);
   const listed=await req('/api/option/');assert.equal(listed.body.data.find(row=>row.key==='SystemName').value,'Fixture gateway');assert.equal(listed.body.data.find(row=>row.key==='ResendKeyConfigured').value,'true');assert.ok(!JSON.stringify(listed.body).includes('fixture-smtp-secret'));assert.ok(!listed.body.data.some(row=>row.key==='ResendApiKey'));
   const stored=(await db.query("SELECT value FROM gateway_settings WHERE key='go.option.SMTPToken'")).rows[0];assert.ok(!JSON.stringify(stored).includes('fixture-smtp-secret'));
   assert.equal((await put('payment_setting.compliance_confirmed',true)).status,400);assert.equal((await put('QuotaPerUnit',100)).status,501);assert.equal((await put('billing_setting.plugin_billing_expr',JSON.stringify({'missing::fixture':'tier("task",u("requests"))'}))).status,400);assert.equal((await put('GroupGroupRatio','{"vip":{"default":-1}}')).status,400);
  });
  await suite.test('scoped root PAT can edit options but cannot confirm payment declarations',async()=>{
   const {keyHash}=await import(`${root}/common/secrets.service.js`),userId=Number((await db.query("SELECT id FROM users WHERE role=100")).rows[0].id);
   const pat='nap_'+'A'.repeat(43),narrow='nap_'+'B'.repeat(43);
   for(const[raw,scopes]of[[pat,['option:read','option:write']],[narrow,['profile:read']]])await db.query('INSERT INTO user_access_tokens(user_id,name,token_hash,token_hint,scopes,created_at)VALUES($1,$2,$3,$4,$5::jsonb,$6)',[userId,'settings fixture',keyHash(raw),raw.slice(-4),JSON.stringify(scopes),Math.floor(Date.now()/1000)]);
   assert.equal((await req('/api/option/',{authToken:pat})).status,200);assert.equal((await req('/api/option/',{authToken:narrow})).status,403);
   assert.equal((await req('/api/option/',{method:'PUT',authToken:pat,body:{key:'SystemName',value:'Fixture gateway'}})).status,200);
   assert.equal((await req('/api/option/',{method:'PUT',authToken:narrow,body:{key:'SystemName',value:'Denied'}})).status,403);
   assert.equal((await req('/api/option/payment_compliance',{method:'POST',authToken:pat,body:{confirmed:true}})).status,403);
  });
  await suite.test('completion metadata uses matching model alias just like the actual pricing engine',async()=>{
   const model='gemini-2.5-pro-thinking-128';await put('ModelRatio',JSON.stringify({[model]:1}));await put('CompletionRatio',JSON.stringify({'gemini-2.5-pro-thinking-*':2}));
   const values=Object.fromEntries((await req('/api/option/')).body.data.map(row=>[row.key,row.value]));assert.equal(JSON.parse(values.CompletionRatioMeta)[model].ratio,2);
  });
  await suite.test('general plugin prices require actual executable source schema and obey the global task switch',async()=>{
   const key='seed3d::doubao-seed3d-2-0-260328',expression='tier("task",u("requests")*0.35)';
   assert.equal((await put('billing_setting.plugin_billing_expr',JSON.stringify({[key]:expression}))).status,200);
   await put('TaskPluginEnabled',false);assert.equal((await put('billing_setting.plugin_billing_expr',JSON.stringify({[key]:'tier("task",u("requests")*0.2)'}))).status,400);
   // 已停用覆盖可原样保留，重新启用前不改其资金语义。
   assert.equal((await put('billing_setting.plugin_billing_expr',JSON.stringify({[key]:expression}))).status,200);await put('TaskPluginEnabled',true);
  });
  await suite.test('mail provider activation validates merged drafts and does not destroy active sender configuration',async()=>{
   assert.equal((await put('EmailProvider','resend')).status,400);assert.equal((await put('EmailProvider','')).status,400);
   await put('ResendFrom','Fixture <sender@example.test>');assert.equal((await put('EmailProvider','resend')).status,200);
   assert.equal((await put('ResendApiKey',' ')).status,400);assert.equal((await put('ResendFrom','not-an-email')).status,400);
   const values=Object.fromEntries((await req('/api/option/')).body.data.map(row=>[row.key,row.value]));assert.equal(values.EmailProvider,'resend');assert.equal(values.ResendFrom,'Fixture <sender@example.test>');
   await put('EmailProvider','smtp');await put('ResendApiKey',' ');assert.equal((await req('/api/option/')).body.data.find(row=>row.key==='ResendKeyConfigured').value,'false');
  });
  await suite.test('public status/content are persistent, safely scoped and weakly revalidated',async()=>{
   await put('console_setting.faq','[{"question":"Question","answer":"Answer"}]');await put('Notice','站点公告');await put('About','About fixture');await put('legal.privacy_policy','Privacy fixture');await put('PasswordLoginEnabled',false);
   const status=await req('/api/status',{authToken:null});assert.equal(status.body.data.system_name,'Fixture gateway');assert.deepEqual(status.body.data.faq,[{question:'Question',answer:'Answer'}]);assert.ok(Array.isArray(status.body.data.announcements));assert.equal(status.body.data.password_login_enabled,false);assert.equal(status.body.data.usd_exchange_rate,7.3);assert.ok(!JSON.stringify(status.body).includes('fixture-smtp-secret'));
   const notice=await req('/api/notice',{authToken:null});assert.equal(notice.body.data,'站点公告');assert.equal(notice.headers.get('cache-control'),'no-cache');assert.ok(notice.headers.get('etag').startsWith('W/'));
   assert.equal((await req('/api/notice',{authToken:null,headers:{'if-none-match':notice.headers.get('etag').slice(2)}})).status,304);
   assert.equal((await req('/api/about',{authToken:null})).body.data,'About fixture');assert.equal((await req('/api/privacy_policy',{authToken:null})).body.data,'Privacy fixture');await put('PasswordLoginEnabled',true);
  });
  await suite.test('pricing/header policy uses original public default and disabled/authenticated modes',async()=>{
   const anonymous={headers:{}};assert.equal(await settings.headerContext(anonymous,'square'),undefined);
   await put('HeaderNavModules','{"pricing":{"enabled":true,"requireAuth":true}}');await assert.rejects(settings.headerContext(anonymous,'square'),error=>error.getStatus()===401);
   assert.equal((await settings.headerContext({headers:{authorization:`Bearer ${token}`}},'square')).user.role,100);
   await put('HeaderNavModules','{"pricing":false}');await assert.rejects(settings.headerContext(anonymous,'square'),error=>error.getStatus()===403);await assert.rejects(settings.headerContext(anonymous,'perf'),error=>error.getStatus()===401);
   await put('HeaderNavModules','{}');assert.equal(await settings.headerContext({headers:{authorization:'Bearer invalid'}},'square'),undefined);await assert.rejects(settings.headerContext({headers:{authorization:'Bearer '+'z'.repeat(43)}},'square'),error=>error.getStatus()===401);
   await put('HeaderNavModules','{"pricing":{"enabled":" FALSE "}}');await assert.rejects(settings.headerContext(anonymous,'square'),error=>error.getStatus()===403);await put('HeaderNavModules','{}');
  });
  await suite.test('public pricing and metrics reject known expired PAT while unknown or ungranted PAT stays anonymous',async()=>{
   const {keyHash}=await import(`${root}/common/secrets.service.js`),owner=Number((await db.query("SELECT id FROM users WHERE role=100")).rows[0].id),expired='nap_'+'E'.repeat(43),ungranted='nap_'+'N'.repeat(43),unknown='nap_'+'U'.repeat(43);
   for(const[raw,scopes,expires]of[[expired,['profile:read'],Math.floor(Date.now()/1000)-1],[ungranted,[],0]])await db.query('INSERT INTO user_access_tokens(user_id,name,token_hash,token_hint,scopes,created_at,expires_at)VALUES($1,$2,$3,$4,$5::jsonb,$6,$7)',[owner,'optional auth fixture',keyHash(raw),raw.slice(-4),JSON.stringify(scopes),Math.floor(Date.now()/1000),expires]);
   for(const path of ['/api/pricing','/api/perf-metrics/summary']){const denied=await req(path,{authToken:expired});assert.equal(denied.status,401);assert.equal(denied.body.code,'ACCESS_TOKEN_EXPIRED');assert.equal((await req(path,{authToken:unknown})).status,200);assert.equal((await req(path,{authToken:ungranted})).status,200);}
  });
  await suite.test('dedicated compliance operation is session-only and audits atomically',async()=>{
   assert.equal((await req('/api/option/payment_compliance',{method:'POST',body:{confirmed:false}})).status,400);
   assert.equal((await req('/api/option/payment_compliance',{method:'POST',body:{confirmed:true}})).status,200);
   const values=Object.fromEntries((await req('/api/option/')).body.data.map(row=>[row.key,row.value]));assert.equal(values['payment_setting.compliance_confirmed'],'true');assert.equal(values['payment_setting.compliance_terms_version'],'v1');
   const event=(await db.query("SELECT params_json FROM security_audit_events WHERE event_key='system.payment_compliance_confirmed'")).rows;assert.equal(event.length,1);assert.ok(!JSON.stringify(event).includes('fixture-smtp-secret'));
  });
  await suite.test('root demotion and audit failure cannot leave partial option writes',async()=>{
   await db.query("CREATE FUNCTION reject_option_audit()RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_key='system.option_update' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END $$");await db.query('CREATE TRIGGER reject_option_audit BEFORE INSERT ON security_audit_events FOR EACH ROW EXECUTE FUNCTION reject_option_audit()');
   try{assert.equal((await put('SystemName','rollback')).status,500);assert.equal((await req('/api/option/')).body.data.find(row=>row.key==='SystemName').value,'Fixture gateway');}finally{await db.query('DROP TRIGGER reject_option_audit ON security_audit_events');await db.query('DROP FUNCTION reject_option_audit()');}
   await db.query("UPDATE users SET role=1 WHERE username='root'");assert.equal((await put('SystemName','denied')).status,403);assert.equal((await req('/api/option/')).status,403);
  });
 }finally{await app.close();process.env.DATABASE_URL=source;await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();}
});
