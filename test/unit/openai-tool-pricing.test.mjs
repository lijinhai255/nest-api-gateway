import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {fixture,ResponseBoundary} from './relay-test-fixture.mjs';
const root=process.env.RELAY_PLUGIN_DIST??'../../dist';
let assertToolPricesSupported;
try{({assertToolPricesSupported}=await import(`${root}/modules/relay/tool-pricing-policy.service.js`));}catch{}
test('custom function billing guard rejects any positive override including model prefixes and undeclared result names',()=>{
 assert.equal(typeof assertToolPricesSupported,'function');for(const prices of [{weather:0.001},{'unknown:model-prefix*':2},{weather:1,'weather:fixture*':0}])assert.throws(()=>assertToolPricesSupported({'tool_price_setting.prices':JSON.stringify(prices)}),error=>error.getStatus?.()===501);assert.doesNotThrow(()=>assertToolPricesSupported({}));assert.doesNotThrow(()=>assertToolPricesSupported({'tool_price_setting.prices':'{"weather":0}'}));
});
test('builtin seed names and three reserved names are not custom function tariffs, while malformed maps fail closed',()=>{
 assert.equal(typeof assertToolPricesSupported,'function');for(const name of ['web_search','web_search_preview','file_search','google_search','image_generation','google_search_grounded_prompt','search_std','search_pro','search_pro_sogou','search_pro_quark','search_strategy_turbo','search_strategy_max','search_strategy_agent','search_strategy_agent_max','bing_web_search','x_search_posts','x_search_profiles','deepseek_search','deepseek_fetch','web_fetch','code_execution','tool_search'])assert.doesNotThrow(()=>assertToolPricesSupported({'tool_price_setting.prices':JSON.stringify({[name]:12,[`${name}:fixture*`]:13})}));for(const invalid of ['null','[]','true','{"weather":"1"}','{"weather":-1}','{"weather":1e400}','{','{"":1}'])assert.throws(()=>assertToolPricesSupported({'tool_price_setting.prices':invalid}),error=>error.getStatus?.()===503);
});
test('actual Relay consults the tool billing capability before reservation even when the client declared no tools',async()=>{
 const {relay,events}=await fixture({toolPricing:{assertSupported:async()=>{throw Object.assign(new Error('unsupported'),{getStatus:()=>501});}}});await assert.rejects(relay.handle({path:'/v1/chat/completions',headers:{},body:{model:'fixture',messages:[{role:'user',content:'hello'}],max_tokens:32}},new ResponseBoundary(),true),error=>error.getStatus?.()===501);assert.deepEqual(events,[]);
});
