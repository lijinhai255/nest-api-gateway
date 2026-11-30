import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Pool } from 'pg';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';

const root=process.env.PRICING_DIST??'../../dist';
test('model pricing HTTP, encrypted option writes, preview and CAS are real',async suite=>{
  const module=await import(`${root}/modules/pricing/pricing.module.js`).catch(()=>({}));
  assert.equal(typeof module.PricingModule,'function','missing pricing HTTP module');
  const original=process.env.DATABASE_URL;assert.ok(original);
  const schema=`pricing_${randomUUID().replaceAll('-','')}`,admin=new Pool({connectionString:original});await admin.query(`CREATE SCHEMA "${schema}"`);
  const url=new URL(original);url.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=url.href;
  process.env.ENCRYPTION_KEY??='fa'.repeat(32);process.env.PUBLIC_ORIGIN='http://127.0.0.1:5173';
  const {ApiErrorFilter}=await import(`${root}/common/api-error.filter.js`);const app=await NestFactory.create(module.PricingModule,{logger:false});app.useGlobalFilters(new ApiErrorFilter());
  try{
    await app.listen(0,'127.0.0.1');const base=await app.getUrl();let token;
    const request=async(path,{method='GET',body}={})=>{const response=await fetch(base+path,{method,headers:{'content-type':'application/json',...(token?{authorization:`Bearer ${token}`}:{})},body:body===undefined?undefined:JSON.stringify(body)});return{status:response.status,body:await response.json()};};
    assert.equal((await request('/api/option/model_pricing')).status,401);
    const password='Root pricing verification passphrase!';await request('/api/setup',{method:'POST',body:{username:'root',password,confirmPassword:password}});
    token=(await request('/api/user/login',{method:'POST',body:{username:'root',password}})).body.data.access_token;
    let version;
    await suite.test('empty model version and preview resolve defaults without persistence',async()=>{
      const read=await request('/api/option/model_pricing?model=fixture');assert.equal(read.status,200);version=read.body.data.entries[0].version;assert.equal(version,read.body.data.empty_version);
      const preview=await request('/api/option/model_pricing/preview',{method:'POST',body:{model_name:'fixture',pricing:{ModelRatio:.125,CompletionRatio:1.5}}});assert.equal(preview.status,200);assert.equal(preview.body.data.effective.ModelRatio,.125);
      assert.equal((await request('/api/option/model_pricing?model=fixture')).body.data.entries[0].version,version);
    });
    await suite.test('CAS writes complete model draft, keeps zero, and encrypts underlying options',async()=>{
      const change={model_name:'fixture',expected_version:version,pricing:{ModelRatio:.125,CompletionRatio:1.5,CacheRatio:.1}};
      assert.equal((await request('/api/option/model_pricing',{method:'PATCH',body:{changes:[change]}})).status,200);
      assert.equal((await request('/api/option/model_pricing',{method:'PATCH',body:{changes:[change]}})).status,409);
      const saved=(await request('/api/option/model_pricing?model=fixture')).body.data.entries[0];assert.equal(saved.configured.ModelRatio,.125);version=saved.version;
      const rows=await admin.query(`SELECT value FROM "${schema}".gateway_settings WHERE key='go.option.ModelRatio'`);assert.ok(rows.rows[0].value.ciphertext);assert.ok(!JSON.stringify(rows.rows[0]).includes('fixture'));
      const free={model_name:'fixture',expected_version:version,pricing:{ModelPrice:0}};assert.equal((await request('/api/option/model_pricing',{method:'PATCH',body:{changes:[free]}})).status,200);
      assert.equal((await request('/api/option/model_pricing?model=fixture')).body.data.entries[0].effective.ModelPrice,0);
    });
    await suite.test('atomic CAS rejects duplicate and stale multi-model changes',async()=>{
      const snapshot=(await request('/api/option/model_pricing?model=fixture&model=second')).body.data;
      const one={model_name:'fixture',expected_version:snapshot.entries.find(e=>e.model_name==='fixture').version,pricing:{ModelRatio:2}};
      const two={model_name:'second',expected_version:'bad',pricing:{ModelRatio:5}};
      assert.equal((await request('/api/option/model_pricing',{method:'PATCH',body:{changes:[one,two]}})).status,409);
      assert.equal((await request('/api/option/model_pricing?model=fixture')).body.data.entries[0].effective.ModelPrice,0);
      assert.equal((await request('/api/option/model_pricing',{method:'PATCH',body:{changes:[one,one]}})).status,400);
      const races=await Promise.all([request('/api/option/model_pricing',{method:'PATCH',body:{changes:[one]}}),request('/api/option/model_pricing',{method:'PATCH',body:{changes:[one]}})]);assert.deepEqual(races.map(r=>r.status).sort(),[200,409]);
    });
    await suite.test('conversion and expression preview never save or invoke upstream',async()=>{
      const fixed=await request('/api/option/model_pricing/convert',{method:'POST',body:{model_name:'fixture',pricing:{ModelPrice:.35}}});assert.equal(fixed.status,200);assert.match(fixed.body.data.expression,/fixed\(0.35\)/);
      const ratio=await request('/api/option/model_pricing/convert',{method:'POST',body:{model_name:'fixture',pricing:{ModelRatio:.125,CompletionRatio:1.5,CacheRatio:.1}}});assert.equal(ratio.status,200);assert.match(ratio.body.data.expression,/p \* 0.25/);
      assert.equal((await request('/api/option/model_pricing/preview',{method:'POST',body:{model_name:'fixture',pricing:{'billing_setting.billing_mode':'tiered_expr','billing_setting.billing_expr':'process.exit()'}}})).status,400);
      assert.deepEqual((await request('/api/option/model_pricing/issues')).body.data,[]);
    });
  }finally{await app.close();process.env.DATABASE_URL=original;await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();}
});
