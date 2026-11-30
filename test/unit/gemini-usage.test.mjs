import assert from 'node:assert/strict';
import test from 'node:test';
import {fixture,ResponseBoundary} from './relay-test-fixture.mjs';
const root=process.env.RELAY_PLUGIN_DIST??'../../dist';
const {geminiStream}=await import(`${root}/modules/providers/adapters/gemini/gemini.adapter.js`);
const first={candidates:[{content:{parts:[{text:'first'}]}}],usageMetadata:{promptTokenCount:3,candidatesTokenCount:1}};
/** 真实native adapter再进入实际Relay，不让转换器重排后的旧usage蒙混成新证据。 */
async function run(rows){const native=rows.map(row=>'data: '+JSON.stringify(row)+'\n\n').join('');const {relay,outcomes}=await fixture({upstreamResponse:()=>geminiStream(new Response(native),'fixture')});const response=new ResponseBoundary();await relay.handle({path:'/pg/chat/completions',headers:{},body:{model:'fixture',messages:[{role:'user',content:'input'}],stream:true,max_tokens:32}},response,true);return{outcomes,text:response.sent.join('')};}
/** 后来的正文、思考文本均意味着早期计数不再覆盖所有生成token。 */
test('native Gemini late content without new usage cannot reuse early billable totals',async()=>{
 for(const part of [{text:' later generated output'},{text:' later thinking output',thought:true}]){const {outcomes,text}=await run([first,{candidates:[{content:{parts:[part]},finishReason:'STOP'}]}]);assert.equal(outcomes[0][1],'uncertain');assert.equal(outcomes[0][2],undefined);assert.ok(!text.endsWith('data: [DONE]\n\n'));}
});
/** 非法最新计数必须覆盖旧候选，即使无新增正文也不能沿用旧usage。 */
test('native Gemini explicit invalid latest usage clears an earlier valid candidate',async()=>{
 for(const candidates of [[{content:{parts:[{text:' later output'}]},finishReason:'STOP'}],[{finishReason:'STOP'}]]){const {outcomes,text}=await run([first,{candidates,usageMetadata:{promptTokenCount:3,candidatesTokenCount:-1}}]);assert.equal(outcomes[0][1],'uncertain');assert.equal(outcomes[0][2],undefined);assert.ok(!text.endsWith('data: [DONE]\n\n'));}
});
/** 同一新增正文帧带完整计数，或之后独立usage帧，都可以形成最新真实证据。 */
test('native Gemini accepts same-frame or later usage-only complete totals',async()=>{
 const last={candidates:[{content:{parts:[{text:' later output'}]},finishReason:'STOP'}]};for(const rows of [[first,{...last,usageMetadata:{promptTokenCount:3,candidatesTokenCount:5}}],[first,last,{usageMetadata:{promptTokenCount:3,candidatesTokenCount:5}}]]){const {outcomes,text}=await run(rows);assert.equal(outcomes[0][1],'success');assert.equal(outcomes[0][2].completion_tokens,5);assert.ok(text.endsWith('data: [DONE]\n\n'));}
});
/** 原生适配器的DONE只代表其结束标志，最新usage缺失/非法时不能视为财务完成。 */
test('native Gemini invalid usage-only terminal frame cannot synthesize a billable stale usage',async()=>{
 const {outcomes,text}=await run([first,{candidates:[{finishReason:'STOP'}]},{usageMetadata:{promptTokenCount:3,candidatesTokenCount:Number.MAX_SAFE_INTEGER,thoughtsTokenCount:1}}]);assert.equal(outcomes[0][1],'uncertain');assert.equal(outcomes[0][2],undefined);assert.ok(!text.endsWith('data: [DONE]\n\n'));
});
