import assert from 'node:assert/strict';
import test from 'node:test';
const base=process.env.SETTINGS_TEST_DIST??'../../dist';
const validation=await import(`${base}/modules/settings/settings.validation.js`).catch(()=>({}));
const content=await import(`${base}/modules/settings/public-content.js`).catch(()=>({}));
/** 缺失设置模块必须先红灯，不能用空成功响应替代验证。 */
test('settings normalize scalar values and reject unsupported or invalid mutations',()=>{
 assert.equal(typeof validation.normalizeOption,'function');
 assert.equal(validation.normalizeOption('PasswordLoginEnabled',false,{}),'false');
 assert.equal(validation.normalizeOption('SMTPPort',587,{}),'587');assert.equal(validation.normalizeOption('QuotaForNewUser','+000',{}),'0');
 assert.throws(()=>validation.normalizeOption('SMTPPort','0',{}));
 assert.throws(()=>validation.normalizeOption('RegisterEnabled','yes',{}));
 assert.throws(()=>validation.normalizeOption('QuotaPerUnit',1000,{}));
 assert.throws(()=>validation.normalizeOption('request_plugin_setting.instances','[]',{}));
 assert.throws(()=>validation.normalizeOption('payment_setting.compliance_confirmed',true,{}));
 assert.throws(()=>validation.normalizeOption('unknown.future.flag','x',{}));
});
test('status code ranges match original Go normalization and reject invalid bounds',()=>{
 assert.equal(typeof validation.parseStatusRanges,'function');
 assert.deepEqual(validation.parseStatusRanges('401， 500 - 502,402,501, 503'),[[401,402],[500,503]]);
 assert.deepEqual(validation.parseStatusRanges(''),[]);
 for(const value of ['99','600','500-400','401,not-a-code'])assert.throws(()=>validation.parseStatusRanges(value));
});
test('secret classification preserves ordinary enable flags and never exposes credential values',()=>{
 assert.equal(typeof validation.isSecretOption,'function');
 for(const key of ['SMTPToken','ResendApiKey','GitHubClientSecret','smtp_password','payment_setting.epay_merchant_private_key'])assert.equal(validation.isSecretOption(key),true);
 for(const key of ['PasswordLoginEnabled','EmailVerificationEnabled','ResendKeyConfigured'])assert.equal(validation.isSecretOption(key),false);
});
test('group and pricing map updates reuse real Go validators before persistence',()=>{
 assert.equal(typeof validation.normalizeOption,'function');
 assert.equal(validation.normalizeOption('GroupRatio','{"default":0.5}',{}),'{"default":0.5}');
 assert.throws(()=>validation.normalizeOption('GroupRatio','{"default":-1}',{}));
 assert.throws(()=>validation.normalizeOption('ModelRatio','{"fixture":-1}',{}));
 assert.throws(()=>validation.normalizeOption('billing_setting.plugin_billing_expr',JSON.stringify({broken:'p'}),{}));
 assert.throws(()=>validation.normalizeOption('ModelPrice','{"fixture":"1"}',{}));
 assert.equal(validation.normalizeOption('ModelRatio','{"fixture":0.25}',{}),'{"fixture":0.25}');
});
test('console public data enforces source field limits and unsafe API descriptions',()=>{
 assert.equal(typeof validation.normalizeOption,'function');
 assert.equal(validation.normalizeOption('console_setting.faq','[{"question":"Q","answer":"A"}]',{}),'[{"question":"Q","answer":"A"}]');
 assert.throws(()=>validation.normalizeOption('console_setting.faq','[{"question":"Q"}]',{}));
 assert.throws(()=>validation.normalizeOption('console_setting.api_info','[{"url":"https://fixture.invalid","route":"/v1","description":"<script>bad</script>","color":"blue"}]',{}));
 assert.throws(()=>validation.normalizeOption('console_setting.announcements','[{"content":"notice","publishDate":"not-a-date"}]',{}));
});
test('Go public content validators use weak matching, stable namespaces and changed content',()=>{
 assert.equal(typeof content.publicContentTag,'function');
 const tag=content.publicContentTag('公开内容');assert.match(tag,/^W\/"[a-f0-9]{64}"$/);
 assert.equal(content.publicContentTag('公开内容'),tag);assert.notEqual(content.publicContentTag('修改内容'),tag);
 assert.equal(content.matchesTag(`"other", ${tag.replace('W/','')}`,tag),true);
 assert.equal(content.matchesTag('*',tag),true);assert.equal(content.matchesTag('"different"',tag),false);
});
test('public sidebar keeps explicit preferences while hiding hosts not implemented yet',()=>{
 assert.equal(typeof content.capabilitySidebar,'function');
 const defaults=JSON.parse(content.capabilitySidebar('{}'));assert.equal(defaults.admin.subscription,false);assert.equal(defaults.console.midjourney,false);
 const saved=JSON.parse(content.capabilitySidebar('{"admin":{"enabled":false,"channel":false,"subscription":true},"console":{"log":false}}'));assert.equal(saved.admin.enabled,false);assert.equal(saved.admin.channel,false);assert.equal(saved.admin.subscription,false);assert.equal(saved.console.log,false);
});
test('active Resend settings are validated before replacing working mail configuration',()=>{
 assert.throws(()=>validation.normalizeOption('EmailProvider','resend',{}));assert.throws(()=>validation.normalizeOption('EmailProvider','',{}));
 const options={EmailProvider:'resend',ResendApiKey:'fixture-key',ResendFrom:'Fixture <sender@example.test>'};
 assert.equal(validation.normalizeOption('EmailProvider','resend',options),'resend');assert.throws(()=>validation.normalizeOption('ResendApiKey',' ',options));assert.throws(()=>validation.normalizeOption('ResendFrom','not-an-email',options));assert.throws(()=>validation.normalizeOption('ResendApiKey','key\r\ninjected',options));
 assert.equal(validation.normalizeOption('ResendFrom','inactive draft',{EmailProvider:'smtp'}),'inactive draft');
});

/** 注册奖励已通过Billing真实接线，配置必须保留独立分支和安全整数上限。 */
test('account creation amounts are supported and invitation activation requires current compliance',()=>{
 assert.equal(validation.normalizeOption('QuotaForNewUser','37',{}),'37');
 assert.equal(validation.normalizeOption('QuotaForNewUser','9007199254740991',{}),'9007199254740991');
 for(const key of ['QuotaForNewUser','QuotaForInviter','QuotaForInvitee'])for(const value of ['-1','9007199254740992','1.5'])assert.throws(()=>validation.normalizeOption(key,value,{}));
 for(const key of ['QuotaForInviter','QuotaForInvitee']){
  assert.throws(()=>validation.normalizeOption(key,'1',{}));
  assert.throws(()=>validation.normalizeOption(key,'1',{'payment_setting.compliance_confirmed':'true','payment_setting.compliance_terms_version':'old'}));
  assert.equal(validation.normalizeOption(key,'0',{}),'0');
  assert.equal(validation.normalizeOption(key,'7',{'payment_setting.compliance_confirmed':'true','payment_setting.compliance_terms_version':'v1'}),'7');
 }
});

/** 两个Go已接线布尔选项不接受字符串真值之外的输入。 */
test('default-token group demo footer and Go free pre-consume are persisted scalar options',()=>{
 for(const key of ['DefaultUseAutoGroup','DemoSiteEnabled','quota_setting.enable_free_model_pre_consume']){assert.equal(validation.normalizeOption(key,true,{}),'true');assert.equal(validation.normalizeOption(key,false,{}),'false');assert.throws(()=>validation.normalizeOption(key,'yes',{}));}
});

/** GitHub只有实际宿主装配且具备必需配置才可启用；Secret仍不读回。 */
test('GitHub settings validate activation without invoking the provider',()=>{
 assert.throws(()=>validation.normalizeOption('GitHubOAuthEnabled',true,{}));
 assert.throws(()=>validation.normalizeOption('GitHubOAuthEnabled',true,{GitHubClientId:'fixture'}));
 assert.equal(validation.normalizeOption('GitHubOAuthEnabled',false,{}),'false');
 assert.equal(validation.normalizeOption('GitHubOAuthEnabled',true,{GitHubClientId:'fixture',GitHubClientSecret:'synthetic-secret'}),'true');
 assert.throws(()=>validation.normalizeOption('GitHubOAuthEnabled','yes',{}));
});
