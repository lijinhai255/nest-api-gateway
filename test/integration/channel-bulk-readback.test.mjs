import 'reflect-metadata';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {Pool} from 'pg';
import {NestFactory} from '@nestjs/core';
const root=process.env.CHANNEL_AUTHZ_DIST??'../../dist';
const {ChannelsModule}=await import(`${root}/modules/channels/channels.module.js`),{DatabaseService}=await import(`${root}/infrastructure/database/database.service.js`),{AuthService}=await import(`${root}/modules/auth/auth.service.js`),{ApiErrorFilter}=await import(`${root}/common/api-error.filter.js`);
/** 后续行AFTER副作用不得在先前readback之后改变整批承诺终态。 */
test('bulk channel writes verify every selected row after all planned writes and trigger effects finish',async suite=>{
 const saved=Object.fromEntries(['DATABASE_URL','PUBLIC_ORIGIN','CHANNEL_ALLOWED_HOSTS','CRITICAL_RATE_LIMIT_ENABLE'].map(key=>[key,process.env[key]])),schema='channel_bulk_'+randomUUID().replaceAll('-',''),admin=new Pool({connectionString:saved.DATABASE_URL,max:1});await admin.query(`CREATE SCHEMA "${schema}"`);const url=new URL(saved.DATABASE_URL);url.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=url.href;process.env.PUBLIC_ORIGIN='http://127.0.0.1:5173';process.env.CHANNEL_ALLOWED_HOSTS='127.0.0.1';process.env.CRITICAL_RATE_LIMIT_ENABLE='false';let app;
 try{
  app=await NestFactory.create(ChannelsModule,{logger:false});app.useGlobalFilters(new ApiErrorFilter());await app.listen(0,'127.0.0.1');const base=await app.getUrl(),db=app.get(DatabaseService),auth=app.get(AuthService),password='Synthetic Bulk Final Readback!',hash=await auth.hashPassword(password);await db.query("INSERT INTO users(username,password_hash,role)VALUES('root-bulk',$1,100)",[hash]);
  const request=async(path,{method='GET',body,token=rootToken}={})=>{const response=await fetch(base+path,{method,headers:{Origin:process.env.PUBLIC_ORIGIN,'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:body===undefined?undefined:JSON.stringify(body)});return{status:response.status,body:await response.json()};};let rootToken;rootToken=(await request('/api/user/login',{method:'POST',token:'',body:{username:'root-bulk',password}})).body.data.access_token;
  const rows=async()=>(await db.query('SELECT id,name,status,base_url,priority,payload FROM channels ORDER BY id')).rows;
  for(const operation of ['batch_status','batch_tag','tag_status','tag_edit','priority','copy','batch_delete'])await suite.test(`${operation}: final collection readback catches a later trigger changing an earlier promised row`,async()=>{
   const ids=[];for(const name of ['first','second']){const created=await request('/api/channel',{method:'POST',body:{mode:'single',channel:{type:1,name,key:'synthetic-key',base_url:'http://127.0.0.1:1',models:'fixture',tag:'bulk'}}});assert.equal(created.status,200);ids.push(created.body.data.ids[0]);}const before=await rows();
   let timing='AFTER UPDATE',condition=`NEW.id=${ids[1]}`,effect=`UPDATE channels SET base_url='http://127.0.0.1:2/unplanned' WHERE id=${ids[0]};`,result;
   if(operation==='copy'){timing='AFTER INSERT';condition=`NEW.id<>${ids[0]} AND NEW.id<>${ids[1]}`;}
   if(operation==='batch_delete'){timing='AFTER DELETE';condition=`OLD.id=${ids[1]}`;effect=`INSERT INTO channels(id,type,name,status,key_ciphertext,base_url,models,group_names,priority,payload)VALUES(${ids[0]},OLD.type,'recreated',OLD.status,OLD.key_ciphertext,OLD.base_url,OLD.models,OLD.group_names,OLD.priority,OLD.payload);`;}
   await db.query(`CREATE FUNCTION cross_row_effect() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF pg_trigger_depth()=1 AND (${condition}) THEN ${effect} END IF; RETURN COALESCE(NEW,OLD); END $$`);await db.query(`CREATE TRIGGER cross_row_effect ${timing} ON channels FOR EACH ROW EXECUTE FUNCTION cross_row_effect()`);
   try{
    if(operation==='batch_status')result=await request('/api/channel/status/batch',{method:'POST',body:{ids,status:2}});
    if(operation==='batch_tag')result=await request('/api/channel/batch/tag',{method:'POST',body:{ids,tag:'changed'}});
    if(operation==='tag_status')result=await request('/api/channel/tag/disabled',{method:'POST',body:{tag:'bulk'}});
    if(operation==='tag_edit')result=await request('/api/channel/tag',{method:'PUT',body:{tag:'bulk',priority:3}});
    if(operation==='priority'){const order=(await request('/api/channel/priority/order')).body.data;result=await request('/api/channel/priority/reorder',{method:'POST',body:{revision:order.revision,restore:order.items.map(item=>({id:item.id,previous:item.priority,priority:3}))}});}
    if(operation==='copy')result=await request(`/api/channel/copy/${ids[0]}`,{method:'POST'});
    if(operation==='batch_delete')result=await request('/api/channel/batch',{method:'POST',body:{ids}});
    assert.equal(result.status,500,operation);assert.deepEqual(await rows(),before,operation);
   }finally{await db.query('DROP TRIGGER cross_row_effect ON channels');await db.query('DROP FUNCTION cross_row_effect()');await db.query('DELETE FROM channels');}
  });
 }finally{await app?.close();await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();for(const[key,value]of Object.entries(saved))if(value===undefined)delete process.env[key];else process.env[key]=value;}
});
