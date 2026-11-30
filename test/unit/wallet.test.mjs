import assert from'node:assert/strict';
import{test}from'node:test';
const root=process.env.WALLET_DIST??'../../dist';
const input=await import(`${root}/modules/redemptions/redemption.input.js`).catch(()=>({}));
const policy=await import(`${root}/modules/wallet/wallet.policy.js`).catch(()=>({}));
test('redemption draft matches Go unicode count quota and expiration boundaries',()=>{
 assert.equal(typeof input.redemptionDraft,'function','missing redemption validation');
 const now=1700000000;
 assert.deepEqual(input.redemptionDraft({name:'兑换码',quota:500000,expired_time:0,count:2},true,now),{name:'兑换码',quota:500000,expired_time:0,count:2});
 assert.equal(input.redemptionDraft({name:'😀'.repeat(20),quota:1,expired_time:now,count:100},true,now).count,100);
 for(const body of [{name:'',quota:1,count:1},{name:'😀'.repeat(21),quota:1,count:1},{name:'a',quota:0,count:1},{name:'a',quota:1,count:101},{name:'a',quota:1,count:0},{name:'a',quota:1,count:1,expired_time:now-1}])assert.throws(()=>input.redemptionDraft(body,true,now));
 assert.throws(()=>input.redemptionDraft({name:'x',quota:1,count:1,user_id:999,key:'chosen-key'},true,now));
});
test('source topup LIKE keeps limited percent wildcards and escapes underscores and bangs',()=>{
 assert.equal(typeof policy.topupSearchPattern,'function');
 assert.equal(policy.topupSearchPattern('order_1!'),'order!_1!!');
 assert.equal(policy.topupSearchPattern('%order%'),'%order%');
 for(const value of ['%%','%a%','%a%b%c%'])assert.throws(()=>policy.topupSearchPattern(value));
});
test('payment compliance preserves exact Go confirmed and terms gate',()=>{
 assert.equal(typeof policy.paymentComplianceConfirmed,'function');
 assert.equal(policy.paymentComplianceConfirmed({}),false);
 assert.equal(policy.paymentComplianceConfirmed({'payment_setting.compliance_confirmed':'true','payment_setting.compliance_terms_version':'v1'}),true);
 assert.equal(policy.paymentComplianceConfirmed({'payment_setting.compliance_confirmed':'true','payment_setting.compliance_terms_version':'v2'}),false);
});
