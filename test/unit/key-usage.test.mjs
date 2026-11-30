import assert from 'node:assert/strict';
import test from 'node:test';
const root=process.env.KEY_USAGE_TEST_DIST??'../../dist';
const {userLogOther}=await import(`${root}/modules/key-usage/key-usage.projection.js`);
const {readOnlyKeyAuthorization}=await import(`${root}/modules/api-keys/api-keys.readonly.js`);

/** Go对null map保留原字符串，对非object标量/数组或损坏文本返回{}；大整数不能IEEE754往返。 */
test('token log ordinary metadata follows Go raw-map visibility without scalar or numeric corruption',()=>{
 for(const [input,expected]of [['',''],['null','null'],[' null ',' null '],['17','{}'],['9007199254740993','{}'],['false','{}'],['"text"','{}'],['[]','{}'],['bad','{}']])assert.equal(userLogOther(input),expected,input);
 assert.equal(userLogOther('{"":9007199254740993,"admin_info":{}}'),'{"":9007199254740993}');
 assert.equal(userLogOther(' {"public_int":9007199254740993} '),' {"public_int":9007199254740993} ');
 const output=userLogOther('{"public_int":9007199254740993,"admin_info":{"secret":"drop"},"root_info":{},"audit_info":{},"channel_id":2,"channel_name":"drop","channel_type":1,"reject_reason":"drop"}');assert.equal(output,'{"public_int":9007199254740993}');
});

/** ReadOnly独立Go鉴权形态，绝不将Node43位含'-'Key按旧Go48位后缀规则误切。 */
test('readonly key syntax preserves Go raw forms and classifies legacy suffix versus exact Bearer',()=>{
 const legacy='A'.repeat(48),modern='B'.repeat(20)+'-'+'C'.repeat(22);
 for(const raw of [legacy,'sk-'+legacy,'Bearer '+legacy,'Bearer sk-'+legacy,'bearer sk-'+legacy]){const parsed=readOnlyKeyAuthorization(raw);assert.equal(parsed.key,'sk-'+legacy);assert.equal(parsed.exact,true);}
 assert.deepEqual(readOnlyKeyAuthorization('Bearer sk-'+legacy+'-7'),{key:'sk-'+legacy,bearer:true,exact:false});
 assert.equal(readOnlyKeyAuthorization('Bearer sk-'+modern).key,'sk-'+modern);
 assert.deepEqual(readOnlyKeyAuthorization('Bearer  sk-'+legacy),{key:'sk-'+legacy,bearer:false,exact:true});
 for(const invalid of [undefined,'','BEARER sk-'+legacy,'nap_'+'x'.repeat(43),'Bearer sk-'+legacy+' suffix','Bearer '+legacy+'\nheader'])assert.throws(()=>readOnlyKeyAuthorization(invalid));
});
