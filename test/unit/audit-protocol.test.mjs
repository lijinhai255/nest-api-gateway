import assert from 'node:assert/strict';
import test from 'node:test';
// 本域输出与其它owner隔离，原始期望来自固定Go的handler/struct/RawMessage规则。
const root=process.env.AUDIT_TEST_DIST??'../../dist';
const {parseAuditFilter,projectAuditOther,projectAuditRecord,AuditFilterError}=await import(`${root}/modules/audit-storage/audit.protocol.js`);

test('audit query follows source aliases bounds first-value and strict time/filter validation',()=>{
 const normal=parseAuditFilter({p:'2',page_size:'0',ps:'3',username:'exact',success:'false',start_timestamp:'9007199254740993',end_timestamp:'9223372036854775807'},null);
 assert.equal(normal.page,2);assert.equal(normal.pageSize,3);assert.equal(normal.offset,3);assert.equal(normal.username,'exact');assert.equal(normal.success,false);assert.equal(normal.startTimestamp,'9007199254740993');assert.equal(normal.endTimestamp,'9223372036854775807');
 assert.equal(parseAuditFilter({page_size:'999'},null).pageSize,100);assert.equal(parseAuditFilter({p:'bad'},null).page,1);assert.equal(parseAuditFilter({p:['2','3'],success:['true','false']},null).page,2);
 const self=parseAuditFilter({username:'victim',user_id:'1',self:'false'},7);assert.equal(self.userId,7);assert.equal(self.username,'');
 for(const input of [{p:'-1'},{p:'100000001'},{page_size:'-1'},{success:'1'},{category:'arbitrary'},{token_ref:'A'.repeat(64)},{start_timestamp:' 1'},{start_timestamp:'9223372036854775808'},{start_timestamp:'3',end_timestamp:'2'}])assert.throws(()=>parseAuditFilter(input,null),AuditFilterError);
});

test('audit typed metadata preserves raw numbers while projections remove only source privileged structures',()=>{
 const raw='{"op":{"action":"user.quota_add","params":{"quota":9223372036854775807,"fraction":0.1234567890123456789,"nested":{"__proto__":{"kept":true}}}},"admin_info":{"admin_id":1,"admin_role":100,"admin_username":"root"},"audit_info":{"method":"PUT","route":"/api/user","path":"/api/user","status":200,"success":true},"root_info":{"marker":"ROOT_ONLY"},"login_method":"password","user_agent":"other-UA","unknown_secret":"DROP_UNKNOWN"}';
 const full=JSON.stringify(projectAuditOther(raw,'root'));assert.ok(full.includes('9223372036854775807'));assert.ok(full.includes('0.1234567890123456789'));assert.ok(full.includes('ROOT_ONLY'));assert.ok(!full.includes('DROP_UNKNOWN'));assert.ok(full.includes('"__proto__"'));
 const admin=projectAuditOther(raw,'admin');assert.equal(Object.hasOwn(admin,'root_info'),false);assert.ok(admin.admin_info);assert.ok(admin.audit_info);
 const self=projectAuditOther(raw,'self');for(const key of ['root_info','admin_info','audit_info'])assert.equal(Object.hasOwn(self,key),false);assert.equal(self.login_method,'password');assert.equal(self.user_agent,'other-UA');assert.ok(self.op);
 assert.equal(Object.prototype.kept,undefined);
});

test('audit metadata uses Go struct zero/omitempty and rejects malformed known fields without echoing source',()=>{
 assert.deepEqual(projectAuditOther('null','root'),{});
 assert.deepEqual(projectAuditOther('{"op":{},"admin_info":{},"audit_info":{},"root_info":{},"login_method":null,"user_agent":null}','root'),{op:{action:''},admin_info:{},audit_info:{method:'',route:'',path:'',status:0,success:false}});
 for(const raw of ['[]','{"op":"SECRET_BAD"}','{"op":{"params":[]}}','{"admin_info":{"admin_id":1.5}}','{"audit_info":{"success":"false"}}','{"root_info":[]}','SECRET_BAD'])assert.throws(()=>projectAuditOther(raw,'root'),error=>!error.message.includes('SECRET_BAD'));
});

test('audit record visibility uses frozen event actor role and self owner rather than current user role',()=>{
 const row={id:'9223372036854775807',event_id:'event-opaque',user_id:'7',username:'frozen',actor_role:100,created_at:'9007199254740993',category:'operation',action:'user.update',token_ref:'',auth_method:'session',ip:'127.0.0.1',user_agent:'top-UA',method:'PUT',route:'/api/user',status:200,success:true,request_id:'request-opaque',content:'Updated user',other_json:'{"admin_info":{"admin_role":100},"audit_info":{},"root_info":{"private":true}}'};
 assert.throws(()=>projectAuditRecord({...row,current_user_role:1},{viewerRole:10,selfUserId:null}));
 const self=projectAuditRecord(row,{viewerRole:100,selfUserId:7});assert.deepEqual(self.other,{});assert.equal(self.user_agent,'top-UA');assert.equal(self.ip,'127.0.0.1');assert.ok(JSON.stringify(self).includes('9223372036854775807'));assert.ok(JSON.stringify(self).includes('9007199254740993'));assert.equal(Object.hasOwn(self,'current_user_role'),false);
 assert.throws(()=>projectAuditRecord({...row,user_id:'8'},{viewerRole:100,selfUserId:7}));
 assert.throws(()=>projectAuditRecord({...row,actor_role:0},{viewerRole:10,selfUserId:null}));
 assert.equal(projectAuditRecord({...row,actor_role:1},{viewerRole:10,selfUserId:null}).username,'frozen');
});
