import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {Module} from '@nestjs/common';
import {NestFactory} from '@nestjs/core';
const root=process.env.RELAY_PLUGIN_DIST??'../../dist';
const {RelayController}=await import(`${root}/modules/relay/relay.controller.js`);
const {RelayService}=await import(`${root}/modules/relay/relay.service.js`);
const {ModelsService}=await import(`${root}/modules/models/models.service.js`);
const {ApiKeysService}=await import(`${root}/modules/api-keys/api-keys.service.js`);
let validateRawSchemaNumbers;
try{({validateRawSchemaNumbers}=await import(`${root}/modules/providers/adapters/openai/schema-numbers.js`));}catch{}
/** 手工JSON保留真正会在HTTP JSON解析时舍入的字面量。 */
const body=(literal,kind='tools')=>'{'+'"model":"fixture","messages":[{"role":"user","content":"x"}],'+(kind==='tools'?'"tools":[{"type":"function","function":{"name":"test","parameters":{"const":'+literal+'}}}]':kind==='functions'?'"functions":[{"name":"test","parameters":{"const":'+literal+'}}]':'"response_format":{"type":"json_schema","json_schema":{"name":"test","schema":{"const":'+literal+'}}}')+'}';
test('raw schema numeric comparison rejects precision loss but allows equal decimal exponent spellings and negative zero',()=>{
 assert.equal(typeof validateRawSchemaNumbers,'function');for(const kind of ['tools','functions','format']){for(const literal of ['0.1','1.2300','1e0','-0','0.000','1e-7','1.25e+2','500000.0'])assert.doesNotThrow(()=>validateRawSchemaNumbers(Buffer.from(body(literal,kind))));for(const literal of ['1.0000000000000001','9007199254740993','1e-400','0.123456789012345678901','-1.00000000000000001'])assert.throws(()=>validateRawSchemaNumbers(Buffer.from(body(literal,kind))),error=>error.getStatus?.()===400&&!error.message.includes(literal));}
 assert.doesNotThrow(()=>validateRawSchemaNumbers(undefined));assert.doesNotThrow(()=>validateRawSchemaNumbers(Buffer.from('{"messages":[{"role":"user","content":"9007199254740993"}],"metadata":{"not_schema":9007199254740993}}')));
});
test('raw schema property key order must not silently change or collapse duplicate keys',()=>{
 assert.equal(typeof validateRawSchemaNumbers,'function');for(const raw of [body('1').replace('"const":1','"properties":{"2":{"type":"string"},"1":{"type":"string"}}'),body('1').replace('"const":1','"properties":{"x":{},"x":{"const":false}}')])assert.throws(()=>validateRawSchemaNumbers(Buffer.from(raw)),error=>error.getStatus?.()===400);assert.doesNotThrow(()=>validateRawSchemaNumbers(Buffer.from(body('1').replace('"const":1','"properties":{"1":{},"2":{},"__proto__":{"const":false}}'))));
});
test('actual rawBody HTTP rejects changed schema numbers before Relay and preserves normal body parsing and size limits',async()=>{
 let calls=0,received;class Host{}Module({controllers:[RelayController],providers:[{provide:RelayService,useValue:{handle:async(req,res)=>{calls++;received=req.body;res.status(200).json({ok:true});}}},{provide:ModelsService,useValue:{}},{provide:ApiKeysService,useValue:{}}]})(Host);const app=await NestFactory.create(Host,{logger:false,rawBody:true});await app.listen(0,'127.0.0.1');
 try{const origin=await app.getUrl();for(const path of ['/v1/chat/completions','/pg/chat/completions']){for(const kind of ['tools','functions','format'])for(const literal of ['1.0000000000000001','9007199254740993']){const rejected=await fetch(origin+path,{method:'POST',headers:{'content-type':'application/json'},body:body(literal,kind)});assert.equal(rejected.status,400);assert.ok(!(await rejected.text()).includes(literal));}}assert.equal(calls,0);const good=await fetch(origin+'/v1/chat/completions',{method:'POST',headers:{'content-type':'application/json'},body:body('1.2300')});assert.equal(good.status,200);assert.equal(received.tools[0].function.parameters.const,1.23);assert.equal(calls,1);const huge=await fetch(origin+'/v1/chat/completions',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({padding:'x'.repeat(120*1024)})});assert.equal(huge.status,413);assert.equal(calls,1);
 const reordered=await fetch(origin+'/v1/chat/completions',{method:'POST',headers:{'content-type':'application/json'},body:body('1').replace('"const":1','"properties":{"2":{},"1":{}}')});assert.equal(reordered.status,400);assert.equal(calls,1);
 }finally{await app.close();}
});
