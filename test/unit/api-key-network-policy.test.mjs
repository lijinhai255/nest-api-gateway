import assert from 'node:assert/strict';
import test from 'node:test';
const root=process.env.KEYS_TEST_DIST??'../../dist';
let policy;try{policy=await import(`${root}/modules/api-keys/key-network-policy.js`);}catch(error){if(error.code!=='ERR_MODULE_NOT_FOUND')throw error;}
/** Go按换行而非逗号分隔；仅无效项不能被误判为空限制。 */
test('IP policy normalizes Go newline space comma and Unicode whitespace semantics',()=>{
 assert.equal(typeof policy?.keyIpRules,'function');
 assert.deepEqual(policy.keyIpRules(' 192.0.2.1, \r\n\t2001:db8::/32\u0085\n,  \n'),['192.0.2.1','2001:db8::/32']);
 assert.deepEqual(policy.keyIpRules('192.0.2.1,198.51.100.1'),['192.0.2.1198.51.100.1']);
 assert.deepEqual(policy.keyIpRules(', \n\r\t'),[]);
});
/** 单地址/CIDR边界及映射IPv6都用真实Node网络原语，非法规则逐项忽略但不放宽。 */
test('IP policy matches Go IPv4 IPv6 CIDR mapped addresses and fail-closed invalid lists',()=>{
 assert.equal(typeof policy?.keyIpAllowed,'function');
 const cases=[
 ['','not-an-ip',true],[', \n',undefined,true],['192.0.2.1','192.0.2.1',true],['192.0.2.1','192.0.2.2',false],
 ['192.0.2.17/24','192.0.2.255',true],['192.0.2.0/24','192.0.3.0',false],['0.0.0.0/0','198.51.100.2',true],
 ['2001:db8::1','2001:0db8:0:0::1',true],['2001:db8::/32','2001:db8:ffff::1',true],['2001:db8::/32','2001:db9::1',false],
 ['192.0.2.0/24','::ffff:192.0.2.8',true],['::ffff:192.0.2.0/120','192.0.2.8',true],['::ffff:192.0.2.8','192.0.2.8',true],
 ['invalid\n192.0.2.1','192.0.2.1',true],['invalid','192.0.2.1',false],['192.0.2.1,198.51.100.1','192.0.2.1',false],
 ['192.0.2.1/33','192.0.2.1',false],['2001:db8::/129','2001:db8::1',false],['192.0.2.1/24junk','192.0.2.1',false],
 ['::/0','192.0.2.1',false],['::/0','::ffff:192.0.2.1',false],['::ffff:192.0.2.0/80','192.0.2.1',false],['::ffff:192.0.2.0/80','::1',true],['192.0.2.1','not-an-ip',false],['192.0.2.1',undefined,false],['2001:db8::1%zone','2001:db8::1',false],
 ];
 for(const [raw,ip,allowed]of cases)assert.equal(policy.keyIpAllowed(raw,ip),allowed,JSON.stringify({raw,ip}));
});
/** Go区分无法解析客户端与已解析但未授权；两者均403，后者保留access_denied。 */
test('API key IP errors distinguish unresolved clients from a denied parsed address',async()=>{
 const {ApiKeysService}=await import(`${root}/modules/api-keys/api-keys.service.js`);
 const keys=new ApiKeysService({query:async()=>({rows:[{api_key_ips:'192.0.2.1',api_key_status:1,api_key_expiry:-1,api_key_remaining:'1',api_key_unlimited:false,status:1}]})},{},{});
 const req=ip=>({ip,headers:{authorization:'Bearer sk-'+'a'.repeat(43)}});
 await assert.rejects(keys.authenticate(req('not-an-ip'),''),error=>error.getStatus()===403&&error.getResponse().message==='Unable to resolve the client IP address');
 await assert.rejects(keys.authenticate(req('198.51.100.1'),''),error=>error.getStatus()===403&&error.getResponse().message==="Your IP address is not on this token's allowlist"&&error.getResponse().code==='access_denied');
});
