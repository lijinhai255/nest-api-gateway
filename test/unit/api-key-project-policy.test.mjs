import assert from 'node:assert/strict';
import test from 'node:test';
const root=process.env.KEYS_TEST_DIST??'../../dist';
const pricing=await import(`${root}/modules/pricing/pricing.config.js`);
let project;try{project=await import(`${root}/modules/api-keys/key-project-policy.js`);}catch(error){if(error.code!=='ERR_MODULE_NOT_FOUND')throw error;}
const options=values=>Object.fromEntries(Object.entries(values).map(([key,value])=>[key,JSON.stringify(value)]));
/** Go用配置存在性，不把显式0当缺省，不把表达式“有值”冒充已经执行成功。 */
test('Go model billing availability preserves explicit zero self-use aliases and expression existence',()=>{
 assert.equal(typeof pricing.hasModelBillingConfig,'function');
 const maps=pricing.pricingMaps(options({ModelPrice:{free:0,'gpt-4-gizmo-*':0},ModelRatio:{ratio:0,'gemini-2.5-pro-thinking-*':2},'billing_setting.billing_mode':{expr:'tiered_expr',empty:'tiered_expr',ignored:'ratio'},'billing_setting.billing_expr':{expr:'syntax not executed here',empty:'  ',ignored:'p'}}));
 for(const name of ['free','ratio','gpt-4-gizmo-abc','gemini-2.5-pro-thinking-1024','expr','deepseek-fetch'])assert.equal(pricing.hasModelBillingConfig(maps,name,false),true,name);
 for(const name of ['unknown','empty','ignored'])assert.equal(pricing.hasModelBillingConfig(maps,name,false),false,name);
 assert.equal(pricing.hasModelBillingConfig(maps,'unknown',true),true);
 assert.equal(pricing.hasModelBillingConfig(pricing.pricingMaps({}),'gpt-4',false),true);
});
/** 选择器限制按来源routing名称回退，pin本身仍由独立exact授权执行。 */
test('project model limits honor source modifiers legacy names and preserve actual effort model IDs',()=>{
 assert.equal(typeof project?.projectModelAllowed,'function');
 for(const [model,limits,opts,expected]of [
 ['gpt-5-high',['gpt-5'],{},true],['gpt-5@effort:high',['gpt-5'],{},true],['gpt-4-gizmo-abc',['gpt-4-gizmo-*'],{},true],
 ['claude-sonnet-4-5-thinking-1024',['claude-sonnet-4-5'],{},true],['gemini-2.5-pro-thinking-1024',['gemini-2.5-pro-thinking-*'],{},true],
 ['gemini-2.5-pro-thinking-1024',['gemini-2.5-pro'],{'gemini.thinking_adapter_enabled':'true'},true],
 ['gemini-2.5-pro-thinking-1024',['gemini-2.5-pro'],{},false],['gpt-5.1-codex-max',['gpt-5.1-codex'],{},false],
 ['gpt-5.1-codex-max',['gpt-5.1-codex-max'],{},true],['opaque@sha256',['opaque'],{},false],
 ['claude-model-thinking-no-number',['claude-model'],{},false],['model',[''],{},false],
 ])assert.equal(project.projectModelAllowed(model,true,limits.join(','),opts),expected,model);
 assert.equal(project.projectModelAllowed('anything',false,'',{}),true);
 for(const entry of ['re:^special',' re:^special '])assert.throws(()=>project.projectModelAllowed('gpt-5-high',true,'gpt-5',{'global.thinking_model_blacklist':JSON.stringify([entry])}),error=>error.getStatus?.()===501);
});

/** 选择器允许的默认别名必须可实际认证；默认pin仍精确，不能被同基础模型的其他别名绕过。 */
test('API key admitted aliases remain usable while the configured pin itself stays exact',async()=>{
 const {ApiKeysService}=await import(`${root}/modules/api-keys/api-keys.service.js`);
 const keys=new ApiKeysService({},{},{});
 assert.doesNotThrow(()=>keys.assertModel({allowedModels:['gpt-5'],defaultModel:'gpt-5-high'},'gpt-5-high'));
 assert.throws(()=>keys.assertModel({allowedModels:['gpt-5'],defaultModel:'gpt-5-high'},'gpt-5-low'),error=>error.getStatus()===403);
});

/** Go列表和新推理存在刻意不同的fallback顺序，不能因为共用helper就扩大列表。 */
test('project listing and inference retain their separate Gemini alias matching contracts',()=>{
 const model='gemini-2.5-pro-thinking-1024',csv='gemini-2.5-pro-thinking-*',opts={'gemini.thinking_adapter_enabled':'true'};
 assert.equal(project.projectModelAllowed(model,true,csv,opts),false);
 assert.equal(project.tokenModelAllowed(model,true,csv,opts),true);
});

/** 任务延迟授权身份只持有模型匹配选项，不能连带返回SMTP或其他凭证。 */
test('model matching identity exports only its fixed nonsecret settings whitelist',()=>{
 const source={'global.thinking_model_blacklist':'[]','global.effort_tail_model_ids':'[]','claude.thinking_adapter_enabled':'true','gemini.thinking_adapter_enabled':'false',SMTPToken:'never-export',ResendApiKey:'never-export'};
 assert.deepEqual(project.modelMatchOptions(source),Object.fromEntries(Object.entries(source).filter(([key])=>!['SMTPToken','ResendApiKey'].includes(key))));
});
