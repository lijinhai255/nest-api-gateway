import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
const root=process.env.AUDIT_WRITER_TEST_DIST??'../../dist';
const {AuditWriterService,auditActorFacts,auditRequestFacts}=await import(`${root}/modules/audit-storage/audit-writer.service.js`);

/** 合成已提交事件，只供Writer测试；没有真实凭证或外部请求。 */
function event(){return{actor:{id:7,username:'entry-name',role:100,authMethod:'access_token'},request:{requestId:'server-id',ip:'127.0.0.1',userAgent:'browser',method:'PUT',route:'/api/user'},category:'operation',action:'user.update',status:200,success:true,content:'Updated a user',other:{admin_info:{admin_id:7,admin_username:'entry-name',admin_role:100,auth_method:'access_token'},op:{action:'user.update',params:{id:9,password_reset:true}}}};}

test('writer freezes safe facts before I/O, keeps actor role and separates admission name from storage lookup',async()=>{
 let release;const wait=new Promise(resolve=>{release=resolve;}),calls=[];
 const writer=new AuditWriterService({query:async(sql,params)=>{calls.push({sql,params});await wait;return{rows:[{id:'1'}],rowCount:1};}}),facts=event();
 const pending=writer.recordAfterCommit(facts);facts.actor.role=1;facts.other.op.params.id=999;facts.request.userAgent='changed';release();await pending;
 assert.equal(calls.length,1);assert.match(calls[0].sql,/INSERT INTO audit_logs/);assert.match(calls[0].sql,/SELECT username FROM users/);
 assert.match(calls[0].sql,/SELECT username FROM users WHERE id=\$2 AND deleted_at IS NULL/);
 const values=calls[0].params;assert.equal(values[1],7);assert.equal(values[2],'');assert.equal(values[3],100);assert.equal(values[7],'');assert.equal(values[8],'access_token');assert.equal(values[10],'browser');
 const other=JSON.parse(values[17]);assert.equal(other.op.params.id,9);assert.equal(other.admin_info.admin_username,'entry-name');assert.equal(other.admin_info.admin_role,100);
 assert.ok(!calls[0].sql.includes('security_audit_events'));assert.ok(!calls[0].sql.includes('source_fingerprint'));
});

test('login keeps provided name and full metadata UA but top-level UA truncates exactly 512 Unicode code points',async()=>{
 const calls=[],writer=new AuditWriterService({query:async(sql,params)=>{calls.push(params);return{rows:[{id:'2'}],rowCount:1};}}),facts=event();
 const agent='😀'.repeat(513)+'\ud800';facts.request.userAgent=agent;facts.category='login';facts.action='login';facts.username='login-name';facts.actor.role=42;facts.other={login_method:'oauth:github',user_agent:agent,op:{action:'login',params:{method:'oauth:github'}}};
 await writer.recordAfterCommit(facts);assert.equal(calls.length,1);assert.equal(calls[0][2],'login-name');assert.equal(calls[0][3],0);assert.equal(calls[0][10],'😀'.repeat(512));assert.equal(JSON.parse(calls[0][17]).user_agent,'😀'.repeat(513)+'�');
});

test('committed business results survive audit DB failure and unsafe event metadata is never sent to SQL',async()=>{
 let calls=0;const writer=new AuditWriterService({query:async()=>{calls++;throw new Error('private driver material');}});
 await assert.doesNotReject(writer.recordAfterCommit(event()));assert.equal(calls,1);
 for(const key of ['password','password_hash','authorization','cookie','proof_token','access_token','api_key','secret','key']){
  const facts=event();facts.other.op.params[key]='synthetic-secret';await assert.doesNotReject(writer.recordAfterCommit(facts));
 }
 const invalid=event();invalid.other.op.params.value=Number.MAX_SAFE_INTEGER+1;await writer.recordAfterCommit(invalid);
 const unknown=event();unknown.other.raw_body='synthetic';await writer.recordAfterCommit(unknown);assert.equal(calls,1);
});

test('request and actor snapshots trust validated identity and server route, never caller URL/query/request-id/forwarding headers',()=>{
 const identity={user:{id:8,username:'actor',role:10},credentialKind:'access_token',scopes:['audit:read']};const actor=auditActorFacts(identity);
 identity.user.role=100;assert.deepEqual(actor,{id:8,username:'actor',role:10,authMethod:'access_token'});assert.ok(Object.isFrozen(actor));
 const req={ip:'127.0.0.2',socket:{remoteAddress:'127.0.0.3'},method:'POST',headers:{'user-agent':'browser','x-request-id':'spoofed','x-forwarded-for':'spoofed','authorization':'Bearer synthetic'},originalUrl:'/api/user?secret=synthetic'};
 const first=auditRequestFacts(req,'/api/user/:id'),again=auditRequestFacts(req,'/api/user/:id');req.headers['user-agent']='changed';
 assert.equal(first.requestId,again.requestId);assert.notEqual(first.requestId,'spoofed');assert.equal(first.ip,'127.0.0.2');assert.equal(first.route,'/api/user/:id');assert.ok(Object.isFrozen(first));assert.equal(first.userAgent,'browser');assert.ok(!JSON.stringify(first).includes('synthetic'));assert.equal(Object.keys(first).length,5);
});

test('Go option.update permits only its setting-name key path with two matching server actions',async()=>{
 const calls=[],writer=new AuditWriterService({query:async(sql,params)=>{calls.push(params);return{rows:[{id:'3'}],rowCount:1};}}),facts=event();
 facts.action='option.update';facts.other={op:{action:'option.update',params:{key:'QuotaForNewUser'}}};await writer.recordAfterCommit(facts);assert.equal(calls.length,1);assert.equal(JSON.parse(calls[0][17]).op.params.key,'QuotaForNewUser');
 const mismatch=event();mismatch.action='option.update';mismatch.other={op:{action:'user.update',params:{key:'synthetic-secret'}}};await writer.recordAfterCommit(mismatch);
 facts.other.op.params.nested={key:'synthetic-secret'};await writer.recordAfterCommit(facts);assert.equal(calls.length,1);
 const getter=event();let reads=0;Object.defineProperty(getter.other.op.params,'nested',{enumerable:true,get(){reads++;return 'synthetic';}});await writer.recordAfterCommit(getter);assert.equal(reads,0);assert.equal(calls.length,1);
});

test('generic plugin route audit permits its public identifier only at the bound route-param key path',async()=>{
 const calls=[],writer=new AuditWriterService({query:async(_sql,params)=>{calls.push(params);return{rows:[{id:'4'}],rowCount:1};}});
 // 公开插件标识来自已匹配路由；这里绝不把op.params.key或任意业务配置解释成标识。
 const fact=(method='POST',route='/api/plugin/task/:key/activate')=>{const value=event();value.action='generic';value.status=500;value.success=false;value.request={...value.request,method,route};value.other={op:{action:'generic',params:{method,route}},audit_info:{method,route,path:route,status:500,success:false,params:{key:'fixture_dml'}}};return value;};
 for(const[method,route]of [['POST','/api/plugin/task/:key/activate'],['POST','/api/plugin/task/:key/status'],['POST','/api/plugin/task/:key/dryrun'],['DELETE','/api/plugin/task/:key/versions/:version']]){await writer.recordAfterCommit(fact(method,route));assert.equal(JSON.parse(calls.at(-1)?.[17]??'{}').audit_info?.params.key,'fixture_dml');}
 assert.equal(calls.length,4);
 const variants=[v=>{v.other.op.params.key='synthetic-secret';},v=>{v.other.audit_info.params.nested={key:'synthetic-secret'};},v=>{v.other.audit_info.route='/api/user/:key';},v=>{v.other.op.action='channel.update';},v=>{v.action='channel.update';},v=>{v.category='security';},v=>{v.request.method='PUT';},v=>{v.request.route='/api/unknown/:key/activate';},v=>{v.other.audit_info.params.key='not/a/plugin/key';}];
 for(const change of variants){const value=fact();change(value);await writer.recordAfterCommit(value);}
 assert.equal(calls.length,4);
});
