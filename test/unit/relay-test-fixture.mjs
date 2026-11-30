import 'reflect-metadata';
import { EventEmitter } from 'node:events';
const root = process.env.RELAY_PLUGIN_DIST ?? '../../dist';
const { RelayService } = await import(`${root}/modules/relay/relay.service.js`);
const { RequestPluginPlan } = await import(`${root}/modules/request-processing/request-plan.js`);
const { PluginEngineService } = await import(`${root}/modules/plugins/runtime/plugin-engine.service.js`);
const { ConfigValidationService } = await import(`${root}/modules/request-processing/config-validation.service.js`);
/** socket边界只记录实际交付，不伪造业务插件或收费结果。 */
export class ResponseBoundary extends EventEmitter { destroyed = false; writableEnded = false; headersSent = false; headers = {}; sent = []; setHeader(name,value) { this.headers[name] = value; } status(code) { this.statusCode = code; return this; } set(headers) { Object.assign(this.headers,headers); return this; } write(value) { this.headersSent = true; this.sent.push(value); return true; } end(value) { if(value)this.sent.push(value); this.writableEnded = true; } json(value) { this.sent.push(value); this.writableEnded = true; } }
/** 真实原始hook在QuickJS执行，认证/PG账务作为可观察外部边界，不访问收费厂商。
 * @param options 合成配置；toolPricing缺省为明确空配置的外部边界，生产Relay必须注入真实加密设置读取服务。
 * @returns 真实Relay及可观察的网络/账务/插件记录。
 */
export async function fixture({ entries = [], upstreamError, provider, channel, processing: customProcessing, answer = 'fixture answer', upstreamResponse, toolPricing = {assertSupported:async()=>undefined} } = {}) {
 const engine = new PluginEngineService(); const configs = new ConfigValidationService(engine); const events = []; const outcomes = []; const failures = []; const plans = []; const quotes = []; const observations = []; const reservations = [];
 const processing = customProcessing ?? { prepare: async (input) => { const plan = new RequestPluginPlan(entries,input,engine,configs); plans.push(plan); return plan; }, record: async () => undefined };
 const providers = provider ?? { prepare: (channel,body) => ({ channel,body:structuredClone(body),model:body.model,path:'/chat/completions',stream:body.stream===true }), applyOverrides: (prepared) => prepared, preflight: () => undefined, preflightPrepared: () => undefined, complete: async (channel, body, signal) => { events.push('dispatch'); if(upstreamError)throw upstreamError; if(upstreamResponse)return upstreamResponse(signal); return new Response(JSON.stringify({choices:[{message:{content:answer}}],usage:{prompt_tokens:3,completion_tokens:2}})); }, completePrepared: async function(prepared,signal) { return this.complete(prepared.channel,prepared.body,signal); } };
 const relay = new RelayService({ requireUser: async () => ({ user:{id:1,username:'fixture',group:'default'},sessionId:'fixture' }) },{}, { select: async () => channel ?? ({id:1,type:1,name:'fixture',base_url:'https://api.openai.com',key:'fixture'}),recordFailure: async (...args) => failures.push(args) },providers,{ assertGroup:async()=>undefined },{ reserve:async(input)=>{reservations.push(structuredClone(input));events.push('reserve');return{requestId:'fixture'};},finalize:async(...args)=>{outcomes.push(args);return{state:args[1]==='success'?'settled':args[1]==='failure'?'refunded':'pending',quota:0};} },{recordPerformance:async(...args)=>{observations.push(args);return true;}},{snapshot:async()=>({}),quote:(snapshot,input)=>{quotes.push(structuredClone(input));return{amount:1000,snapshot:{}};}},processing,toolPricing);
 return {relay,events,outcomes,failures,engine,configs,plans,quotes,observations,reservations};
}
