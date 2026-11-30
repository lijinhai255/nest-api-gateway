import assert from 'node:assert/strict';
import { test } from 'node:test';

const root = process.env.PRICING_DIST ?? '../../dist';
const engine = await import(`${root}/modules/pricing/pricing.engine.js`).catch(() => ({}));
const options = values => Object.fromEntries(Object.entries(values).map(([key,value])=>[key,JSON.stringify(value)]));
const base = values => options({ModelRatio:{fixture:.125},CompletionRatio:{fixture:1.5},CacheRatio:{fixture:.1},CreateCacheRatio:{fixture:1.25},GroupRatio:{default:1,discount:.5},...values});

test('pricing engine exists and uses exact decimals and Go half-up rounding',()=>{
  assert.equal(typeof engine.snapshotFromOptions,'function','missing price snapshot implementation');
  const price=engine.snapshotFromOptions(base(), 'fixture');
  assert.equal(engine.chargePrice(price,{prompt_tokens:3,completion_tokens:2}).quota,1);
  assert.equal(engine.chargePrice(price,{prompt_tokens:0,completion_tokens:0}).quota,0);
  assert.equal(engine.chargePrice(engine.snapshotFromOptions(base({ModelRatio:{fixture:.1},CompletionRatio:{fixture:1}}),'fixture'),{prompt_tokens:5,completion_tokens:0}).quota,1);
  assert.equal(engine.chargePrice(engine.snapshotFromOptions(base({ModelRatio:{fixture:.000001}}),'fixture'),{prompt_tokens:1,completion_tokens:0}).quota,1);
});
test('fixed zero is free, per-call price and group override preserve decimals',()=>{
  const free=engine.snapshotFromOptions(base({ModelPrice:{fixture:0}}),'fixture');
  assert.equal(engine.quotePrice(free,{promptTokens:100,maxOutputTokens:100}).amount,0);
  assert.equal(engine.chargePrice(free,{prompt_tokens:4,completion_tokens:9}).quota,0);
  const fixed=engine.snapshotFromOptions(base({ModelPrice:{fixture:.35},GroupGroupRatio:{vip:{discount:.1}}}),'fixture','discount','vip');
  assert.equal(engine.chargePrice(fixed,{prompt_tokens:0,completion_tokens:0}).quota,17500);
  assert.equal(engine.quotePrice(fixed,{promptTokens:0,maxOutputTokens:0}).amount,17500);
});
test('cache read/write and Claude TTL normalize without double charging',()=>{
  const price=engine.snapshotFromOptions(base({ModelRatio:{fixture:1},CompletionRatio:{fixture:1}}),'fixture');
  assert.equal(engine.chargePrice(price,{prompt_tokens:100,completion_tokens:2,prompt_tokens_details:{cached_tokens:50,cache_creation_tokens:20}}).quota,62);
  assert.equal(engine.chargePrice(price,{prompt_tokens:100,completion_tokens:0,prompt_tokens_details:{cached_tokens:90,cache_creation_tokens:30}}).quota,47);
  assert.equal(engine.chargePrice(price,{prompt_tokens:10,completion_tokens:0,usage_semantic:'anthropic',cache_read_input_tokens:50,cache_creation_input_tokens:20,cache_creation:{ephemeral_5m_input_tokens:10,ephemeral_1h_input_tokens:10}}).quota,48);
  assert.throws(()=>engine.chargePrice(price,{prompt_tokens:10,completion_tokens:1,prompt_tokens_details:{cached_tokens:-1}}));
});
test('quotes cover discounted and premium categories; unknown imported price fails closed',()=>{
  const price=engine.snapshotFromOptions(base({ModelRatio:{fixture:1},CompletionRatio:{fixture:2},CreateCacheRatio:{fixture:4}}),'fixture');
  assert.ok(engine.quotePrice(price,{promptTokens:100,maxOutputTokens:20}).amount>=440);
  assert.throws(()=>engine.snapshotFromOptions(base(),'never-priced-model'));
  assert.equal(engine.chargePrice(engine.snapshotFromOptions({...base(),SelfUseModeEnabled:'true'},'never-priced-model'),{prompt_tokens:1,completion_tokens:0}).quota,38);
  assert.equal(engine.chargePrice(engine.snapshotFromOptions({},'preview','default','default',{inputRate:1,outputRate:2}),{prompt_tokens:2,completion_tokens:3}).quota,8);
});
test('model defaults, aliases and locked completion rules follow upstream',()=>{
  const o=options({ModelRatio:{'gpt-5':1,'gpt-4-gizmo-*':2},CompletionRatio:{'gpt-5':1}});
  assert.equal(engine.snapshotFromOptions(o,'gpt-5').completionRatio,'8');
  assert.equal(engine.snapshotFromOptions(o,'gpt-4-gizmo-abc').modelRatio,'2');
  assert.equal(engine.snapshotFromOptions({},'gpt-4o').modelRatio,'1.25');
});
test('safe expressions settle token and fixed prices and quote interior maxima',()=>{
  const expr=expression=>engine.snapshotFromOptions(base({'billing_setting.billing_mode':{fixture:'tiered_expr'},'billing_setting.billing_expr':{fixture:expression}}),'fixture');
  const token=expr('tier("standard", p * 2 + cr * 0.2 + c * 6)');
  assert.equal(engine.chargePrice(token,{prompt_tokens:100,completion_tokens:10,prompt_tokens_details:{cached_tokens:50}}).quota,85);
  assert.equal(engine.chargePrice(expr('tier("request", fixed(0.35))'),{prompt_tokens:0,completion_tokens:0}).quota,175000);
  const interior=expr('p < 50 ? p * 100 : p');
  assert.ok(engine.quotePrice(interior,{promptTokens:100,maxOutputTokens:1}).amount>=2450);
  assert.throws(()=>engine.quotePrice(expr('1 / (p - 50)'),{promptTokens:100,maxOutputTokens:0}));
  assert.throws(()=>engine.snapshotFromOptions(base({'billing_setting.billing_mode':{fixture:'tiered_expr'},'billing_setting.billing_expr':{fixture:'process.exit()'}}),'fixture'));
});
test('expression rounding, native OpenAI cache-write aliases and frozen request factors follow Go',()=>{
  const expr=expression=>engine.snapshotFromOptions(base({'billing_setting.billing_mode':{fixture:'tiered_expr'},'billing_setting.billing_expr':{fixture:expression}}),'fixture');
  assert.equal(engine.chargePrice(expr('p * 0.1'),{prompt_tokens:1,completion_tokens:0}).quota,0);
  const cache={prompt_tokens:100,completion_tokens:0,prompt_tokens_details:{cached_tokens:10,cache_write_tokens:40,cache_creation_input_tokens:30,cache_write_tokens_details:{ttl_30m_tokens:20,ttl_12h_tokens:20}}};
  assert.equal(engine.chargePrice(expr('p * 2'),cache).quota,120);
  assert.ok(engine.quotePrice(expr('p * 2'),{promptTokens:100,maxOutputTokens:0}).amount>=120);
  assert.equal(engine.chargePrice(expr('p * 2 + cc * 1'),cache).quota,90);
  const price=expr('tier("request", fixed(0.01)) * (header(" X-Priority ") == "high" ? 2 : 1)');
  const quote=engine.quotePrice(price,{promptTokens:10,maxOutputTokens:1,request:{headers:{' X-Priority ':' high '}}});
  assert.equal(engine.chargePrice(quote.snapshot,{prompt_tokens:0,completion_tokens:0}).quota,10000);
  assert.ok(!quote.snapshot.expression.includes('header('));
  assert.throws(()=>expr('tier("request", fixed(0.01)) * 2'),'server bound-factor compiler must not poison strict draft validation');
  assert.throws(()=>engine.quotePrice(expr('header("Authorization") == "foo" ? p: c'),{promptTokens:1,maxOutputTokens:1,request:{headers:{Authorization:'foo'}}}));
});
test('cached image overlap is split once and malformed cached subcategories reject settlement',()=>{
  const price=engine.snapshotFromOptions(base({'billing_setting.billing_mode':{fixture:'tiered_expr'},'billing_setting.billing_expr':{fixture:'p * 2 + cr * 0.2 + img * 4 + img_cr * 1'}}),'fixture');
  const usage={prompt_tokens:100,completion_tokens:0,prompt_tokens_details:{cached_tokens:30,image_tokens:50,cached_tokens_details:{image_tokens:20,text_tokens:10}}};
  assert.equal(engine.chargePrice(price,usage).quota,111);
  assert.throws(()=>engine.chargePrice(price,{...usage,prompt_tokens_details:{...usage.prompt_tokens_details,cached_tokens_details:{image_tokens:'20'}}}));
});
test('original Go Claude quota golden counts remain exact',()=>{
  const price=engine.snapshotFromOptions(options({ModelRatio:{fixture:2.5},CompletionRatio:{fixture:5},CacheRatio:{fixture:.1},CreateCacheRatio:{fixture:1.25}}),'fixture');
  // 原版service/text_quota_test.go TestClaudeCacheOnlyUsage，保持真实期望额度。
  for(const [usage,expected]of [
    [{cache_creation_input_tokens:20000,cache_creation:{ephemeral_1h_input_tokens:20000}},100000],
    [{cache_creation_input_tokens:100,cache_creation:{ephemeral_5m_input_tokens:100}},313],
    [{cache_read_input_tokens:100},25],[{},0],
  ])assert.equal(engine.chargePrice(price,{prompt_tokens:0,completion_tokens:0,usage_semantic:'anthropic',...usage}).quota,expected);
});
test('usage sanitizer drops unknown secrets and fractional vendor costs while keeping known counters',()=>{
  const raw={prompt_tokens:10,completion_tokens:2,total_tokens:12,cost:.00014,api_key:'unknown-secret-marker-43',completion_tokens_details:{reasoning_tokens:1,accepted_prediction_tokens:2,private_key:'unknown-secret-marker-43'},prompt_tokens_details:{cached_tokens:1,vendor_extra:{credential:'unknown-secret-marker-43'}}};
  const sanitized=engine.validatedUsage(raw);
  assert.deepEqual(sanitized,{prompt_tokens:10,completion_tokens:2,total_tokens:12,completion_tokens_details:{reasoning_tokens:1,accepted_prediction_tokens:2},prompt_tokens_details:{cached_tokens:1}});
  assert.ok(!JSON.stringify(sanitized).includes('unknown-secret-marker-43'));
  assert.throws(()=>engine.validatedUsage({...raw,prompt_tokens_details:{cached_tokens:'1'}}));
});
test('Go int32 charges saturate but strict pre-consume budgets reject overflow',()=>{
  const price=engine.snapshotFromOptions(base({ModelPrice:{fixture:1e20}}),'fixture');
  assert.equal(engine.chargePrice(price,{prompt_tokens:0,completion_tokens:0}).quota,2147483647);
  assert.throws(()=>engine.quotePrice(price,{promptTokens:1,maxOutputTokens:1}));
});
test('expression settlement preserves Go float operation order at half-quota boundaries',()=>{
  const price=engine.snapshotFromOptions(base({GroupRatio:{default:2.32},'billing_setting.billing_mode':{fixture:'tiered_expr'},'billing_setting.billing_expr':{fixture:'tier("base", p * 12.5)'}}),'fixture');
  // 原版ComputeTieredQuotaWithRequest先/1e6再*QuotaPerUnit再*group，14.499999999999998必须舍到14。
  assert.equal(engine.chargePrice(price,{prompt_tokens:1,completion_tokens:0}).quota,14);
});

test('preview legacy prices override built-in model defaults only before Go pricing is configured',()=>{
  const legacy=engine.snapshotFromOptions({},'gpt-4o','default','default',{inputRate:10,outputRate:20});
  assert.equal(legacy.mode,'legacy');assert.equal(engine.chargePrice(legacy,{prompt_tokens:1,completion_tokens:1}).quota,30);
  const migrated=engine.snapshotFromOptions({ModelRatio:'{"gpt-4o":1.25}',CompletionRatio:'{"gpt-4o":4}'},'gpt-4o','default','default',{inputRate:10,outputRate:20});
  assert.equal(migrated.mode,'ratio');assert.equal(engine.chargePrice(migrated,{prompt_tokens:1,completion_tokens:1}).quota,6);
});
test('request context strings cannot survive into a billable expression snapshot',()=>{
  const expression='tier("normal", param("messages.0.content") == p ? p : p + c)';
  const price=engine.snapshotFromOptions(base({'billing_setting.billing_mode':{fixture:'tiered_expr'},'billing_setting.billing_expr':{fixture:expression}}),'fixture');
  const input={promptTokens:100,maxOutputTokens:20,request:{body:{messages:[{content:'private-prompt-marker'}]}}};
  assert.throws(()=>engine.quotePrice(price,input));
  const folded=engine.snapshotFromOptions(base({'billing_setting.billing_mode':{fixture:'tiered_expr'},'billing_setting.billing_expr':{fixture:'tier("normal", has(param("messages.0.content"), "secret") ? p : c)'}}),'fixture');
  const quote=engine.quotePrice(folded,{...input,request:{body:{messages:[{content:'secret p c private-prompt-marker'}]}}});
  assert.equal(quote.snapshot.expression.includes('private-prompt-marker'),false);
});
