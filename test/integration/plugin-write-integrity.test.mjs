import 'reflect-metadata';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {Pool} from 'pg';
import {NestFactory} from '@nestjs/core';
const root=process.env.CHANNEL_AUTHZ_DIST??'../../dist';
const {RequestProcessingModule}=await import(`${root}/modules/request-processing/request-processing.module.js`),{DatabaseService}=await import(`${root}/infrastructure/database/database.service.js`),{AuthService}=await import(`${root}/modules/auth/auth.service.js`),{ApiErrorFilter}=await import(`${root}/common/api-error.filter.js`);
/** 只验证现有Root插件DML，不注册新宿主或执行厂商请求。 */
test('existing plugin management requires real intended version and cascade storage before success',async suite=>{
 const saved=Object.fromEntries(['DATABASE_URL','PUBLIC_ORIGIN','CHANNEL_ALLOWED_HOSTS','CRITICAL_RATE_LIMIT_ENABLE'].map(key=>[key,process.env[key]])),schema='plugin_storage_'+randomUUID().replaceAll('-',''),admin=new Pool({connectionString:saved.DATABASE_URL,max:1});await admin.query(`CREATE SCHEMA "${schema}"`);const url=new URL(saved.DATABASE_URL);url.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=url.href;process.env.PUBLIC_ORIGIN='http://127.0.0.1:5173';process.env.CHANNEL_ALLOWED_HOSTS='127.0.0.1';process.env.CRITICAL_RATE_LIMIT_ENABLE='false';let app;
 try{
  app=await NestFactory.create(RequestProcessingModule,{logger:false});app.useGlobalFilters(new ApiErrorFilter());await app.listen(0,'127.0.0.1');const base=await app.getUrl(),db=app.get(DatabaseService),auth=app.get(AuthService),password='Synthetic plugin write integrity!',hash=await auth.hashPassword(password);await db.query("INSERT INTO users(username,password_hash,role)VALUES('root-plugin-storage',$1,100)",[hash]);
  const request=async(path,{method='GET',body,token=rootToken}={})=>{const response=await fetch(base+path,{method,headers:{Origin:process.env.PUBLIC_ORIGIN,'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:body===undefined?undefined:JSON.stringify(body)});return{status:response.status,body:await response.json()};};let rootToken;rootToken=(await request('/api/user/login',{method:'POST',token:'',body:{username:'root-plugin-storage',password}})).body.data.access_token;
  const source=(version,key='fixture_dml')=>`export const meta={apiVersion:1,key:'${key}',name:'Fixture',version:'${version}',author:{name:'Fixture'}};export function ingress(ctx,req){return {action:'continue'}}`,versions=async()=>(await db.query("SELECT id,key,version,source_hash,active,enabled,remark FROM task_plugins WHERE key='fixture_dml' ORDER BY id")).rows;
  const prepare=async()=>{for(const version of ['1.0.0','2.0.0'])assert.equal((await request('/api/plugin/task',{method:'POST',body:{source:source(version)}})).status,200);return versions();};
  const trigger=async(event,body,table='task_plugins')=>{await db.query(`CREATE FUNCTION corrupt_plugin() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${body} END $$`);await db.query(`CREATE TRIGGER corrupt_plugin ${event} ON ${table} FOR EACH ROW EXECUTE FUNCTION corrupt_plugin()`);};
  const clear=async(table='task_plugins')=>{await db.query(`DROP TRIGGER corrupt_plugin ON ${table}`);await db.query('DROP FUNCTION corrupt_plugin()');};
  for(const operation of ['activation_suppression','status_rewrite','delete_suppression','fallback_suppression','new_source_rewrite','existing_remark_rewrite','cross_version_after'])await suite.test(`${operation} fails and rolls back the complete version set and success audit`,async()=>{
   const before=await prepare(),first=Number(before[0].id),second=Number(before[1].id);let event='BEFORE UPDATE',body='RETURN NULL;',path='/api/plugin/task/fixture_dml/activate',method='POST',input={version:'2.0.0'};
   if(operation==='activation_suppression')event='BEFORE UPDATE OF active';
   if(operation==='status_rewrite'){path='/api/plugin/task/fixture_dml/status';input={enabled:false};body='NEW.enabled=OLD.enabled; RETURN NEW;';}
   if(operation==='delete_suppression'){event='BEFORE DELETE';path='/api/plugin/task/fixture_dml/versions/2.0.0?force=true';method='DELETE';input=undefined;}
   if(operation==='fallback_suppression'){body=`IF NEW.id=${second} THEN RETURN NULL; END IF; RETURN NEW;`;event='BEFORE UPDATE OF active';path='/api/plugin/task/fixture_dml/versions/1.0.0?force=true';method='DELETE';input=undefined;}
   if(operation==='new_source_rewrite'){event='BEFORE INSERT';body="NEW.source='source-corruption-marker'; RETURN NEW;";path='/api/plugin/task';input={source:source('3.0.0')};}
   if(operation==='existing_remark_rewrite'){body="NEW.remark='rewritten'; RETURN NEW;";path='/api/plugin/task';input={source:source('1.0.0'),remark:'requested'};}
   if(operation==='cross_version_after'){event='AFTER UPDATE';body=`IF pg_trigger_depth()=1 AND NEW.id=${second} AND NEW.active THEN UPDATE task_plugins SET remark='after-other-version' WHERE id=${first}; END IF; RETURN NEW;`;}
   await trigger(event,body);try{const result=await request(path,{method,body:input});assert.equal(result.status,500,operation);assert.notEqual(result.body.success,true);assert.equal(JSON.stringify(result.body).includes('source-corruption-marker'),false);assert.deepEqual(await versions(),before);const last=(await db.query("SELECT success,status FROM audit_logs WHERE category='operation' ORDER BY id DESC LIMIT 1")).rows[0];assert.equal(last.success,false);assert.equal(last.status,500);}finally{await clear();await db.query("DELETE FROM task_plugins WHERE key='fixture_dml'");}
  });
  await suite.test('cascade channel suppression cannot disable the plugin while reporting an unapplied channel write',async()=>{
   const before=await prepare(),created=await request('/api/channel',{method:'POST',body:{mode:'single',channel:{type:1,name:'Synthetic binding reference',key:'synthetic-key',models:'fixture',base_url:'http://127.0.0.1:1'}}}),id=created.body.data.ids[0];
   // 只构造历史引用，不宣称该任务绑定已成为可执行的type60/61宿主。
   await db.query("UPDATE channels SET payload=jsonb_set(payload,'{setting}',jsonb_build_object('task_plugin_key','fixture_dml')) WHERE id=$1",[id]);await trigger('BEFORE UPDATE OF status','RETURN NULL;','channels');try{const result=await request('/api/plugin/task/fixture_dml/status?cascade=true',{method:'POST',body:{enabled:false}});assert.equal(result.status,500);assert.deepEqual(await versions(),before);assert.equal((await db.query('SELECT status FROM channels WHERE id=$1',[id])).rows[0].status,1);}finally{await clear('channels');await db.query('DELETE FROM channels');await db.query("DELETE FROM task_plugins WHERE key='fixture_dml'");}
  });
  await suite.test('version trigger cannot silently undo an earlier factory-option write',async()=>{
   const key='request-filter';assert.equal((await request('/api/plugin/task',{method:'POST',body:{source:source('9.0.0',key)}})).status,200);const settings=(await db.query('SELECT key,value FROM gateway_settings ORDER BY key')).rows;
   await trigger('AFTER UPDATE',"IF pg_trigger_depth()=1 THEN DELETE FROM gateway_settings WHERE key='go.option.TaskPluginDisabledFactoryKeys'; END IF; RETURN NEW;");try{assert.equal((await request(`/api/plugin/task/${key}/status`,{method:'POST',body:{enabled:false}})).status,500);assert.deepEqual((await db.query('SELECT key,value FROM gateway_settings ORDER BY key')).rows,settings);assert.equal((await db.query('SELECT enabled FROM task_plugins WHERE key=$1 AND active',[key])).rows[0].enabled,true);}finally{await clear();await db.query('DELETE FROM task_plugins WHERE key=$1',[key]);}
  });
 }finally{await app?.close();await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();for(const[key,value]of Object.entries(saved))if(value===undefined)delete process.env[key];else process.env[key]=value;}
});
