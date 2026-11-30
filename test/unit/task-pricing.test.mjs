import assert from 'node:assert/strict';
import {test}from'node:test';
const root=process.env.PRICING_DIST??'../../dist';
const engine=await import(`${root}/modules/pricing/task-pricing.engine.js`).catch(()=>({}));
const pin={pluginKey:'fixture-task',pluginVersion:'1.0.0',sourceHash:'a'.repeat(64)};
const plugin={key:pin.pluginKey,name:'Fixture task',version:pin.pluginVersion,sourceHash:pin.sourceHash,models:['fixture'],enabled:true,completionUsageRequired:true,usageSchema:{requests:{type:'number',unit:'count'},seconds:{type:'number',unit:'second'},resolution:{type:'string',enum:['720p','1080p']},audio:{type:'boolean'}}};
const input={...pin,model:'fixture',group:'default',userGroup:'default',facts:{requests:1,seconds:10,resolution:'1080p',audio:false}};
const maps=values=>Object.fromEntries(Object.entries(values).map(([k,v])=>[k,JSON.stringify(v)]));
const fixed=price=>maps({ModelPrice:{fixture:price},GroupRatio:{default:1}});
const expression=value=>maps({'billing_setting.billing_mode':{fixture:'tiered_expr'},'billing_setting.billing_expr':{fixture:value},GroupRatio:{default:1}});
test('task fixed/free snapshot exists and uses Go truncation with trusted positive multipliers',()=>{
  assert.equal(typeof engine.quoteTaskFromOptions,'function','missing task quote engine');
  const quote=engine.quoteTaskFromOptions(fixed(.35),{...input,facts:{requests:1}},plugin);assert.equal(quote.amount,175000);assert.equal(quote.snapshot.kind,'task');assert.equal(quote.snapshot.task.pluginVersion,'1.0.0');
  assert.equal(engine.chargeTaskPrice(quote.snapshot,{requests:2,seconds:100}).quota,175000,'per-call fee stays frozen');
  assert.equal(engine.quoteTaskFromOptions(fixed(0),input,plugin).amount,0);
  const tiny={...input,facts:{requests:1.5}};assert.equal(engine.quoteTaskFromOptions(fixed(.000003),tiny,plugin).amount,1,'truncate .000003*500000=1 then*1.5=1');
  assert.equal(engine.quoteTaskFromOptions(fixed(.35),{...input,facts:{requests:0}},plugin).amount,175000,'zero multiplier does not make fixed price free');
});
test('task USD expression scales once and uses bounded actual facts',()=>{
  const options=expression('tier("video", u("seconds") * (u("resolution") == "1080p" ? 0.4 : 0.2))');
  const quote=engine.quoteTaskFromOptions(options,{...input,bounds:{seconds:{min:0,max:20},resolution:{values:['720p','1080p']}}},plugin);
  assert.ok(quote.amount>=4000000);assert.equal(engine.chargeTaskPrice(quote.snapshot,{seconds:5,resolution:'1080p'}).quota,1000000);
  assert.throws(()=>engine.chargeTaskPrice(quote.snapshot,{seconds:21,resolution:'1080p'}));
  assert.throws(()=>engine.chargeTaskPrice(quote.snapshot,{seconds:5,resolution:'4k'}));
  assert.throws(()=>engine.chargeTaskPrice(quote.snapshot));
  const noComplete=engine.quoteTaskFromOptions(options,{...input,bounds:{seconds:{min:10,max:10},resolution:{values:['1080p']}}},{...plugin,completionUsageRequired:false});
  assert.equal(engine.chargeTaskPrice(noComplete.snapshot).quota,2000000);
  assert.equal(engine.chargeTaskPrice(noComplete.snapshot).details.matched_tier,'video');
});
test('task prices prefer plugin override, reject unbounded facts and pin mismatch before submit',()=>{
  const override=maps({ModelPrice:{fixture:.35},'billing_setting.plugin_billing_expr':{'fixture-task::fixture':'u("seconds") * 0.1'}});
  const quote=engine.quoteTaskFromOptions(override,{...input,bounds:{seconds:{min:0,max:10}}},plugin);assert.equal(quote.snapshot.mode,'expression');assert.equal(engine.chargeTaskPrice(quote.snapshot,{seconds:5}).quota,250000);
  assert.throws(()=>engine.quoteTaskFromOptions(override,input,plugin));
  assert.throws(()=>engine.quoteTaskFromOptions(fixed(.35),{...input,sourceHash:'b'.repeat(64)},plugin));
  assert.throws(()=>engine.quoteTaskFromOptions(fixed(.35),input,{...plugin,enabled:false}));
  assert.throws(()=>engine.quoteTaskFromOptions(expression('tier("request", fixed(0.1))'),input,plugin));
  assert.throws(()=>engine.quoteTaskFromOptions(expression('p * 0.1'),input,plugin));
  assert.throws(()=>engine.quoteTaskFromOptions(expression('u("seconds")'),{...input,bounds:{seconds:{min:0,max:3601}}},plugin));
  assert.throws(()=>engine.quoteTaskFromOptions(expression('1 / (u("seconds") - 5)'),{...input,bounds:{seconds:{min:0,max:10}}},plugin));
});
test('task schema drops unknown secrets, freezes only safe facts and covers non-monotonic usage',()=>{
  const quote=engine.quoteTaskFromOptions(expression('u("seconds") < 5 ? u("seconds") * 1 : 0.1'),{...input,bounds:{seconds:{min:0,max:10}},facts:{...input.facts,api_key:'must-never-persist'}},plugin);
  assert.ok(quote.amount>=2000000);assert.ok(!JSON.stringify(quote.snapshot).includes('must-never-persist'));
  const charged=engine.chargeTaskPrice(quote.snapshot,{seconds:3,api_key:'must-never-persist'});assert.equal(charged.quota,1500000);assert.ok(!JSON.stringify(charged).includes('must-never-persist'));
  assert.throws(()=>engine.quoteTaskFromOptions(fixed(.35),{...input,facts:{requests:'1'}},plugin));
});
test('legacy ratio task uses known completion token counters and rejects missing cap',()=>{
  const options=maps({ModelPrice:{},ModelRatio:{fixture:.1}});
  assert.throws(()=>engine.quoteTaskFromOptions(options,input,plugin));
  const quote=engine.quoteTaskFromOptions(options,{...input,facts:{requests:1},totalTokensBound:100},plugin);
  assert.equal(quote.amount,25000);
  assert.equal(engine.chargeTaskPrice(quote.snapshot,{totalTokens:10}).quota,1);
  assert.throws(()=>engine.chargeTaskPrice(quote.snapshot,{totalTokens:101}));
});
