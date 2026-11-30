import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {NestFactory} from '@nestjs/core';

/** 独立合成库验证生产manual资金元数据、Go trace、所有者隐私、NDJSON与真实免费开关。 */
test('manual wallet production assembly preserves non-chat trace and privacy across log outlets',async suite=>{
 // source/admin/scoped仅服务本次随机schema，compiled来自根冻结输出。
 const source=process.env.DATABASE_URL,compiled=process.env.MANUAL_ROOT_DIST??'../../dist';assert.ok(source);
 const admin=new Pool({connectionString:source,max:1}),schema='manual_root_'+randomUUID().replaceAll('-','');await admin.query(`CREATE SCHEMA "${schema}"`);
 const scoped=new URL(source);scoped.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=scoped.href;process.env.PUBLIC_ORIGIN='http://127.0.0.1:5173';process.env.CRITICAL_RATE_LIMIT_ENABLE='false';
 const {AppModule}=await import(`${compiled}/app.module.js`),{DatabaseService}=await import(`${compiled}/infrastructure/database/database.service.js`),{AuthService}=await import(`${compiled}/modules/auth/auth.service.js`),{ApiErrorFilter}=await import(`${compiled}/common/api-error.filter.js`),{PricingService}=await import(`${compiled}/modules/pricing/pricing.service.js`),{BillingService}=await import(`${compiled}/modules/billing/billing.service.js`);
 const app=await NestFactory.create(AppModule,{logger:false});app.useGlobalFilters(new ApiErrorFilter());
 try{
  await app.listen(0,'127.0.0.1');const db=app.get(DatabaseService),auth=app.get(AuthService),base=await app.getUrl(),password='Synthetic manual root passphrase!';
  const rows=(await db.query("INSERT INTO users(username,password_hash,role,quota)VALUES('manual-log-root',$1,100,100),('manual-log-owner',$1,1,20) RETURNING id,username",[await auth.hashPassword(password)])).rows;
  const rootId=Number(rows.find(row=>row.username==='manual-log-root').id),ownerId=Number(rows.find(row=>row.username==='manual-log-owner').id);let rootToken,ownerToken;
  /** @param path 本机API。 @param method HTTP方法。 @param body Go表单。 @param token 服务端真实会话。 @returns 原始Response供JSON/NDJSON分流。 */
  const request=(path,method='GET',body,token=rootToken)=>fetch(base+path,{method,headers:{'Content-Type':'application/json',Origin:process.env.PUBLIC_ORIGIN,...(token?{Authorization:`Bearer ${token}`}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  rootToken=(await(await request('/api/user/login','POST',{username:'manual-log-root',password})).json()).data.access_token;ownerToken=(await(await request('/api/user/login','POST',{username:'manual-log-owner',password})).json()).data.access_token;
  let trace,journalId;
  await suite.test('production journal and usage FK use real registered non-cascading financial entities',()=>{
   assert.equal(db.dataSource.getMetadata('ManualQuotaAdjustment').tableName,'manual_quota_adjustments');const log=db.dataSource.getMetadata('UsageLog');assert.equal(log.findColumnWithPropertyName('manual_adjustment_id').isNullable,true);const relation=log.findRelationWithPropertyPath('manualAdjustment');assert.equal(relation.inverseEntityMetadata.tableName,'manual_quota_adjustments');assert.equal(relation.onDelete,'NO ACTION');assert.equal(relation.isCascadeRemove,false);
  });
  await suite.test('real manual adjustment is visible and searchable by server trace without fake chat ledger',async()=>{
   const changed=await request('/api/user/manage','POST',{id:ownerId,action:'add_quota',mode:'override',value:-5});assert.equal(changed.status,200);assert.equal((await changed.json()).success,true);trace=changed.headers.get('x-oneapi-request-id');assert.ok(trace);
   const journal=(await db.query('SELECT * FROM manual_quota_adjustments')).rows[0];journalId=String(journal.id);assert.equal(journal.balance_after,'-5');
   const byOwner=(await(await request('/api/log/self?request_id='+encodeURIComponent(trace),'GET',undefined,ownerToken)).json()).data;assert.equal(byOwner.total,1);assert.equal(byOwner.items[0].request_id,trace);assert.equal(byOwner.items[0].type,1);assert.equal(byOwner.items[0].quota,0);assert.equal(byOwner.items[0].ip,'');assert.ok(!Object.hasOwn(JSON.parse(byOwner.items[0].other),'admin_info'));
   const byRoot=(await(await request('/api/log?request_id='+encodeURIComponent(trace))).json()).data;assert.equal(byRoot.total,1);assert.equal(JSON.parse(byRoot.items[0].other).admin_info.admin_id,rootId);
   assert.equal((await db.query('SELECT count(*)FROM billing_ledger')).rows[0].count,'0');assert.equal((await db.dataSource.getRepository('ManualQuotaAdjustment').findOneByOrFail({id:journalId})).balance_after,-5);
  });
  await suite.test('manual source trace supports opaque text and intentionally empty names remain frozen',async()=>{
   const id=randomUUID(),opaque='opaque/trace:manual-non-uuid';
   await db.query("INSERT INTO manual_quota_adjustments(id,user_id,actor_id,mode,requested_value,balance_before,balance_after,username,actor_username,actor_role,request_id,auth_method)VALUES($1,$2,$3,'override',-5,-5,-5,'','manual-log-root',100,$4,'session')",[id,ownerId,rootId,opaque]);
   // 源日志可保留空名字快照；当前用户名已存在时也不能把历史空名补成新名字。IP故障注入仍须受manual出口隐私约束。
   await db.query("INSERT INTO usage_logs(user_id,channel,model_name,type,quota,prompt_tokens,completion_tokens,use_time,is_stream,source_username,source_token_name,source_request_id,ip,other,manual_adjustment_id)VALUES($1,0,'',1,0,0,0,0,false,'','',$2,'198.51.100.42',$3,$4)",[ownerId,opaque,JSON.stringify({op:{action:'user.quota_override'},admin_info:{admin_username:'private-operator'},root_info:{private:'root-only'},audit_info:{private:'audit-only'}}),id]);
   const payload=(await(await request('/api/log?request_id='+encodeURIComponent(opaque))).json()).data;assert.equal(payload.total,1);assert.equal(payload.items[0].username,'');assert.equal(payload.items[0].token_name,'');assert.equal(payload.items[0].request_id,opaque);assert.equal(payload.items[0].ip,'');
   assert.equal((await(await request('/api/log?username=manual-log-owner&request_id='+encodeURIComponent(opaque))).json()).data.total,0);
   const self=(await(await request('/api/log/self?request_id='+encodeURIComponent(opaque),'GET',undefined,ownerToken)).json()).data;assert.equal(self.total,1);assert.equal(self.items[0].username,'');assert.equal(self.items[0].ip,'');for(const key of ['admin_info','root_info','audit_info'])assert.ok(!Object.hasOwn(JSON.parse(self.items[0].other),key));
  });
  await suite.test('NDJSON and stats share manual trace scope and never expose operator IP or journal internals',async()=>{
   const response=await request('/api/log/self/export','GET',undefined,ownerToken);assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/ndjson/);const lines=(await response.text()).trim().split('\n').map(line=>JSON.parse(line));assert.equal(lines.at(-1).success,true);assert.equal(lines.at(-1).data.count,2);
   for(const line of lines.slice(0,-1)){assert.equal(line.type,1);assert.equal(line.ip,'');assert.ok(line.request_id);assert.ok(!Object.hasOwn(line,'manual_adjustment_id'));for(const key of ['admin_info','root_info','audit_info'])assert.ok(!Object.hasOwn(JSON.parse(line.other),key));}
   assert.ok(!JSON.stringify(lines).includes('198.51.100.42'));assert.ok(!JSON.stringify(lines).includes('private-operator'));
   const other=(await(await request('/api/log/self?user_id='+rootId,'GET',undefined,ownerToken)).json()).data;assert.equal(other.total,2);
   const stat=(await(await request('/api/log/stat')).json()).data;assert.equal(stat.quota,0);
  });
  await suite.test('root free pre-consume option changes new native snapshots and preserves older snapshots',async()=>{
   const put=async(key,value)=>{const response=await request('/api/option/','PUT',{key,value});assert.equal(response.status,200);assert.equal((await response.json()).success,true);};
   const initial=(await(await request('/api/option/')).json()).data;assert.equal(initial.find(row=>row.key==='quota_setting.enable_free_model_pre_consume').value,'true');
   await put('ModelRatio','{"manual-root-free":0}');const pricing=app.get(PricingService),before=await pricing.snapshot('manual-root-free');assert.equal(before.admission.requirePositiveWallet,true);
   await assert.rejects(app.get(BillingService).reserve({userId:ownerId,channelId:0,model:'manual-root-free',amount:0,stream:false,priceSnapshot:before}),error=>error.getStatus()===402);
   await put('quota_setting.enable_free_model_pre_consume',false);const after=await pricing.snapshot('manual-root-free');assert.equal(after.admission.freeModel,true);assert.equal(after.admission.requirePositiveWallet,false);assert.equal(before.admission.requirePositiveWallet,true);
   await app.get(BillingService).reserve({userId:ownerId,channelId:0,model:'manual-root-free',amount:0,stream:false,priceSnapshot:after});assert.equal((await db.query('SELECT quota FROM users WHERE id=$1',[ownerId])).rows[0].quota,'-5');
  });
 }finally{await app.close();await admin.query(`DROP SCHEMA "${schema}" CASCADE`);await admin.end();process.env.DATABASE_URL=source;delete process.env.CRITICAL_RATE_LIMIT_ENABLE;}
});
