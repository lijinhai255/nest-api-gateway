import 'reflect-metadata';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {Pool} from 'pg';
import {NestFactory} from '@nestjs/core';
const root=process.env.CHANNEL_AUTHZ_DIST??'../../dist';
const {ChannelsModule}=await import(`${root}/modules/channels/channels.module.js`),{DatabaseService}=await import(`${root}/infrastructure/database/database.service.js`),{AuthService}=await import(`${root}/modules/auth/auth.service.js`),{SecretsService}=await import(`${root}/common/secrets.service.js`),{ApiErrorFilter}=await import(`${root}/common/api-error.filter.js`),form=await import(`${root}/common/channel-source-form.js`);
/** 真实PG触发器模拟抑制、改写和AFTER二次写；只验证本域交易不触业务库。 */
test('channel configuration and private source baseline commit only after actual full readback',async suite=>{
 const saved=Object.fromEntries(['DATABASE_URL','PUBLIC_ORIGIN','CHANNEL_ALLOWED_HOSTS','CRITICAL_RATE_LIMIT_ENABLE'].map(key=>[key,process.env[key]])),schema='channel_store_'+randomUUID().replaceAll('-',''),admin=new Pool({connectionString:saved.DATABASE_URL,max:1});await admin.query(`CREATE SCHEMA "${schema}"`);const url=new URL(saved.DATABASE_URL);url.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=url.href;process.env.PUBLIC_ORIGIN='http://127.0.0.1:5173';process.env.CHANNEL_ALLOWED_HOSTS='127.0.0.1';process.env.CRITICAL_RATE_LIMIT_ENABLE='false';let app;
 try{
  app=await NestFactory.create(ChannelsModule,{logger:false});app.useGlobalFilters(new ApiErrorFilter());await app.listen(0,'127.0.0.1');const base=await app.getUrl(),db=app.get(DatabaseService),auth=app.get(AuthService),secrets=app.get(SecretsService),password='Synthetic channel persistence!',hash=await auth.hashPassword(password);await db.query("INSERT INTO users(username,password_hash,role)VALUES('root-store',$1,100)",[hash]);
  const request=async(path,{method='GET',body,token=rootToken}={})=>{const response=await fetch(base+path,{method,headers:{Origin:process.env.PUBLIC_ORIGIN,'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:body===undefined?undefined:JSON.stringify(body)});return{status:response.status,body:await response.json()};};let rootToken;rootToken=(await request('/api/user/login',{method:'POST',token:'',body:{username:'root-store',password}})).body.data.access_token;
  const create=async name=>request('/api/channel',{method:'POST',body:{mode:'single',channel:{type:1,name,key:'store-secret-marker',models:'fixture',base_url:'http://127.0.0.1:1',setting:' {"system_prompt":"fixed"} ',tag:'store'}}});
  const first=(await create('first')).body.data.ids[0],second=(await create('second')).body.data.ids[0],rows=()=>db.query('SELECT * FROM channels ORDER BY id'),before=(await rows()).rows;
  const trigger=async(timing,event,body)=>{await db.query(`CREATE FUNCTION fail_write() RETURNS trigger LANGUAGE plpgsql AS $body$ BEGIN ${body} END $body$`);await db.query(`CREATE TRIGGER injected_channel_write ${timing} ${event} ON channels FOR EACH ROW EXECUTE FUNCTION fail_write()`);};
  const clear=async()=>{await db.query('DROP TRIGGER IF EXISTS injected_channel_write ON channels');await db.query('DROP FUNCTION IF EXISTS fail_write()');};
  const unchanged=async()=>assert.deepEqual((await rows()).rows,before);
  await suite.test('create suppression, value rewrite and private-column suppression all roll back the inserted row',async()=>{
   for(const [timing,event,body]of [['BEFORE','INSERT','RETURN NULL;'],['BEFORE','INSERT',"NEW.name='rewritten'; RETURN NEW;"],['BEFORE','UPDATE',"IF OLD.go_form_ciphertext IS NULL AND NEW.go_form_ciphertext IS NOT NULL THEN RETURN NULL; END IF; RETURN NEW;"]]){await trigger(timing,event,body);try{const failed=await create('must-rollback');assert.equal(failed.status,500);assert.equal(JSON.stringify(failed.body).includes('store-secret-marker'),false);await unchanged();}finally{await clear();}}
  });
  await suite.test('update suppression, BEFORE rewrite and AFTER rewrite cannot return success or change prior baseline',async()=>{
   for(const [timing,body]of [['BEFORE','RETURN NULL;'],['BEFORE',"NEW.name='rewritten'; RETURN NEW;"],['AFTER',"IF pg_trigger_depth()=1 THEN UPDATE channels SET name='after-rewrite' WHERE id=NEW.id; END IF; RETURN NEW;"]]){await trigger(timing,'UPDATE',body);try{const failed=await request('/api/channel',{method:'PUT',body:{id:first,name:'requested'}});assert.equal(failed.status,500);await unchanged();}finally{await clear();}}
  });
  await suite.test('nullable priority rewrite to NULL cannot masquerade as persisted numeric zero',async()=>{
   await trigger('BEFORE','UPDATE','NEW.priority=NULL; RETURN NEW;');try{const failed=await request('/api/channel',{method:'PUT',body:{id:first,priority:0}});assert.equal(failed.status,500);await unchanged();}finally{await clear();}
  });
  await suite.test('raw config write and later baseline suppression or rewrite cannot split the same transaction',async()=>{
   for(const body of ["IF NEW.go_form_ciphertext IS DISTINCT FROM OLD.go_form_ciphertext THEN RETURN NULL; END IF; RETURN NEW;","IF NEW.go_form_ciphertext IS DISTINCT FROM OLD.go_form_ciphertext THEN NEW.go_form_ciphertext=OLD.go_form_ciphertext; END IF; RETURN NEW;"]){await trigger('BEFORE','UPDATE',body);try{assert.equal((await request('/api/channel',{method:'PUT',body:{id:first,setting:' {"system_prompt":"changed"} '}})).status,500);await unchanged();}finally{await clear();}}
  });
  await suite.test('batch second-row suppression rolls back the first row; copy and priority writes also require actual storage',async()=>{
   await trigger('BEFORE','UPDATE',`IF NEW.id=${second} THEN RETURN NULL; END IF; RETURN NEW;`);try{assert.equal((await request('/api/channel/status/batch',{method:'POST',body:{ids:[first,second],status:2}})).status,500);await unchanged();}finally{await clear();}
   await trigger('BEFORE','UPDATE','RETURN NULL;');try{const order=(await request('/api/channel/priority/order')).body.data;assert.equal((await request('/api/channel/priority/reorder',{method:'POST',body:{revision:order.revision,id:first,target_id:second,position:'after'}})).status,500);await unchanged();}finally{await clear();}
   await trigger('BEFORE','INSERT',"NEW.name='copy-rewrite'; RETURN NEW;");try{assert.equal((await request(`/api/channel/copy/${first}`,{method:'POST'})).status,500);await unchanged();}finally{await clear();}
  });
  await suite.test('ordinary operations preserve exact baseline; malformed private data only blocks consumers that need it',async()=>{
   const original=before[0].go_form_ciphertext;assert.equal((await request('/api/channel',{method:'PUT',body:{id:first,priority:9}})).status,200);let row=(await db.query('SELECT * FROM channels WHERE id=$1',[first])).rows[0];assert.equal(row.go_form_ciphertext,original);assert.equal(form.decodeChannelSourceForm(row.go_form_ciphertext,{channelId:first,createdTime:Number(row.created_time)},form.projectChannelSource(row),secrets).setting.value,' {"system_prompt":"fixed"} ');
   await db.query('UPDATE channels SET go_form_ciphertext=$2 WHERE id=$1',[first,'bad-private-marker']);assert.equal((await request(`/api/channel/${first}/status`,{method:'POST',body:{status:2}})).status,200);assert.equal((await request('/api/channel',{method:'PUT',body:{id:first,priority:7}})).status,200);const bad=await request('/api/channel',{method:'PUT',body:{id:first,setting:' {"system_prompt":"fixed"} '}});assert.equal(bad.status,503);assert.equal(JSON.stringify(bad.body).includes('bad-private-marker'),false);const listed=await request(`/api/channel/${first}`);assert.equal(listed.status,200);assert.equal(JSON.stringify(listed.body).includes('go_form_ciphertext'),false);assert.equal(JSON.stringify(listed.body).includes('store-secret-marker'),false);
  });
 }finally{await app?.close();await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();for(const[key,value]of Object.entries(saved))if(value===undefined)delete process.env[key];else process.env[key]=value;}
});
