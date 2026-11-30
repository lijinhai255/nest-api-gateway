import 'reflect-metadata';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as pause} from 'node:timers/promises';
import test from 'node:test';
import {Pool} from 'pg';
import {NestFactory} from '@nestjs/core';
/** 随机schema内验证Go NDJSON真实导出，不把分页列表或空成功当导出实现。 */
test('usage exports stream real owner-bound records with terminal count and resource locks',async suite=>{
 // base为隔离编译目录，缺失真实控制器必须先红灯。
 const base=process.env.USAGE_EXPORT_DIST??'../../dist';const exported=await import(`${base}/modules/usage/usage-export.controller.js`).catch(()=>({}));assert.equal(typeof exported.UsageExportController,'function','missing real usage export controller');
 const source=process.env.DATABASE_URL;assert.ok(source);const admin=new Pool({connectionString:source}),schema=`export_${randomUUID().replaceAll('-','')}`;await admin.query(`CREATE SCHEMA "${schema}"`);const scoped=new URL(source);scoped.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=scoped.href;
 const {UsageModule}=await import(`${base}/modules/usage/usage.module.js`),{DatabaseService}=await import(`${base}/infrastructure/database/database.service.js`),{AuthService}=await import(`${base}/modules/auth/auth.service.js`),{UsageService}=await import(`${base}/modules/usage/usage.service.js`),{SecretsService}=await import(`${base}/common/secrets.service.js`),{writeGoOptions}=await import(`${base}/infrastructure/settings/go-options.js`),{ApiErrorFilter}=await import(`${base}/common/api-error.filter.js`);
 const app=await NestFactory.create(UsageModule,{logger:false});app.useGlobalFilters(new ApiErrorFilter());
 try{
  await app.listen(0,'127.0.0.1');const origin=await app.getUrl(),db=app.get(DatabaseService),auth=app.get(AuthService),usage=app.get(UsageService),secrets=app.get(SecretsService),now=Math.floor(Date.now()/1000),password='Export fixture passphrase!',tokens={},ids={};
  for(const[name,role]of[['root',100],['admin',10],['owner',1],['other',1]]){ids[name]=Number((await db.query('INSERT INTO users(username,password_hash,role)VALUES($1,$2,$3)RETURNING id',[name,await auth.hashPassword(password),role])).rows[0].id);const response=await fetch(origin+'/api/user/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:name,password})});tokens[name]=(await response.json()).data.access_token;}
  const query=`start_timestamp=${now-86400}&end_timestamp=${now+3600}`,request=async(path,user='owner')=>{const response=await fetch(origin+path,{headers:user?{authorization:`Bearer ${tokens[user]}`}:{}}),text=await response.text();return{status:response.status,headers:response.headers,lines:text.trim().split('\n').filter(Boolean).map(line=>JSON.parse(line))};};
  for(let i=0;i<125;i++)await db.query("INSERT INTO usage_logs(user_id,type,quota,model_name,is_historical,source_request_id,source_username,other,created_at,channel,prompt_tokens,completion_tokens,use_time,is_stream)VALUES($1,2,10,'export-fixture',true,$2,'owner',$3,$4,0,0,0,0,false)",[ids.owner,`owner-${i}`,JSON.stringify({public:1,admin_info:{source:'admin'},root_info:{source:'root'},large:9007199254740992}),now-i]);
  await db.query("INSERT INTO usage_logs(user_id,type,quota,model_name,is_historical,source_request_id,source_username,created_at,channel,prompt_tokens,completion_tokens,use_time,is_stream)VALUES($1,2,30,'other-fixture',true,'other','other',$2,0,0,0,0,false),($3,2,1,'old',true,'old','owner',$4,0,0,0,0,false)",[ids.other,now,ids.owner,now-400*86400]);
  await suite.test('anonymous and ordinary all-export are denied; self ignores foreign owner and pagination',async()=>{
   assert.equal((await request('/api/log/self/export?'+query,null)).status,401);assert.equal((await request('/api/log/export?'+query)).status,403);
   const result=await request(`/api/log/self/export?${query}&user_id=${ids.other}&p=2&page_size=1`);assert.equal(result.status,200);assert.match(result.headers.get('content-type'),/application\/x-ndjson/);assert.equal(result.headers.get('cache-control'),'no-store');assert.equal(result.lines.length,126);assert.deepEqual(result.lines.at(-1),{success:true,message:'',data:{count:125}});
   assert.equal(result.lines[0].request_id,'owner-124');assert.equal(result.lines[0].id,1);assert.equal(result.lines[124].id,125);assert.ok(result.lines.slice(0,-1).every(row=>row.user_id===ids.owner));assert.ok(!JSON.stringify(result.lines).includes('admin_info'));assert.ok(!JSON.stringify(result.lines).includes('root_info'));
  });
  await suite.test('admin and root projections preserve source ordering and scoped metadata',async()=>{
   const adminResult=await request('/api/log/export?'+query,'admin');assert.equal(adminResult.lines.at(-1).data.count,126);assert.ok(JSON.stringify(adminResult.lines).includes('admin_info'));assert.ok(!JSON.stringify(adminResult.lines).includes('root_info'));assert.ok(JSON.stringify((await request('/api/log/export?'+query,'root')).lines).includes('root_info'));
   const filtered=await request('/api/log/export?'+query+'&username=owner&model_name=export-%25','admin');assert.equal(filtered.lines.at(-1).data.count,125);assert.equal(filtered.lines[0].request_id,'owner-0');
   assert.deepEqual((await request('/api/log/self/export?'+query+'&model_name=missing')).lines,[{success:true,message:'',data:{count:0}}]);
  });
  await suite.test('source user switch and maximum range are enforced for all export roles',async()=>{
   await db.transaction(client=>writeGoOptions(client,secrets,{'log_setting.user_export_enabled':'false'}));assert.equal((await request('/api/log/self/export?'+query)).lines[0].success,false);assert.equal((await request('/api/log/self/export?'+query,'admin')).lines[0].success,true);
   await db.transaction(client=>writeGoOptions(client,secrets,{'log_setting.user_export_enabled':'true'}));
   for(const role of ['root','admin','owner'])assert.equal((await request(`/api/log/${role==='owner'?'self/':''}export?start_timestamp=${now-366*86400}`,role)).lines[0].success,false);
   await db.transaction(client=>writeGoOptions(client,secrets,{'log_setting.user_export_enabled':'true'}));
  });
  await suite.test('one export per actor spans PG connections and other users are independent',async()=>{
   let release,entered;const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);const signal=new AbortController();
   const running=usage.exportLogs({actorId:ids.owner,ownerId:ids.owner,role:1,query:{start_timestamp:String(now-86400)},signal:signal.signal,onStart:()=>{},write:async()=>{entered();await gate;}});await started;
   try{assert.equal((await request('/api/log/self/export?'+query)).lines[0].message,'Another log export is running. Try again after it finishes.');assert.equal((await request('/api/log/self/export?'+query,'other')).lines.at(-1).data.count,1);}finally{release();await running;}
   assert.equal((await request('/api/log/self/export?'+query)).lines.at(-1).data.count,125);
  });
  await suite.test('real PG cursor error produces a sanitized failure last line and releases the transaction lock',async()=>{
   const original=db.transaction.bind(db);db.transaction=work=>original(client=>{let fetches=0;return work({...client,query:async(sql,params)=>{if(sql==='FETCH FORWARD 1 FROM usage_export'&&++fetches===2)await client.query('SELECT 1/0 /* synthetic-private-db-detail */');return client.query(sql,params);}});});
   try{const failed=await request('/api/log/self/export?'+query);assert.equal(failed.status,200);assert.equal(failed.lines.length,2);assert.equal(failed.lines[0].request_id,'owner-124');assert.equal(failed.lines.at(-1).success,false);assert.equal(failed.lines.at(-1).message,'Failed to export logs');assert.ok(!JSON.stringify(failed.lines).includes('synthetic-private-db-detail'));assert.ok(!failed.lines.some(row=>row.success===true));}finally{db.transaction=original;}
   assert.equal((await request('/api/log/self/export?'+query)).lines.at(-1).data.count,125);
  });
  await suite.test('disconnect while authentication waits never enters cursor or waits for an already lost drain event',async()=>{
   const original=auth.requireUser.bind(auth),originalExport=usage.exportLogs.bind(usage);let release,entered,disconnected,authenticated,enteredExport=false;
   const didClose=new Promise(resolve=>disconnected=resolve),didAuthenticate=new Promise(resolve=>authenticated=resolve);
   const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);auth.requireUser=async request=>{if(request.headers['x-auth-hold']){request.res.once('close',disconnected);entered();await gate;const identity=await original(request);authenticated();return identity;}return original(request);};usage.exportLogs=async input=>{enteredExport=true;return originalExport(input);};
   const abort=new AbortController(),pending=fetch(origin+'/api/log/self/export?'+query,{headers:{authorization:`Bearer ${tokens.owner}`,'x-auth-hold':'fixture'},signal:abort.signal}).catch(()=>undefined);
   try{await started;abort.abort();await pending;await didClose;release();await didAuthenticate;await pause(0);assert.equal(enteredExport,false);}finally{release();auth.requireUser=original;usage.exportLogs=originalExport;}
   assert.equal((await request('/api/log/self/export?'+query)).lines.at(-1).data.count,125);
  });
  await suite.test('client abort releases database cursor and lock without inventing a terminal success',async()=>{
   await db.query("UPDATE usage_logs SET content=repeat('fixture-',8192) WHERE user_id=$1",[ids.owner]);const abort=new AbortController(),response=await fetch(origin+'/api/log/self/export?'+query,{headers:{authorization:`Bearer ${tokens.owner}`},signal:abort.signal});const reader=response.body.getReader();assert.equal((await reader.read()).done,false);abort.abort();await reader.cancel().catch(()=>{});
   let recovered=false;for(let attempt=0;attempt<40;attempt++){const result=await request('/api/log/self/export?'+query);if(result.lines.at(-1)?.data?.count===125){recovered=true;break;}await pause(25);}assert.equal(recovered,true);
  });
 }finally{await app.close();process.env.DATABASE_URL=source;await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();}
});
