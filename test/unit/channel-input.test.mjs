import assert from 'node:assert/strict';
import test from 'node:test';
// root允许配置校验在独立构建运行，不调用数据库或厂商。
const root=process.env.CHANNEL_PARITY_DIST??'../../dist';
const {parseChannelInput}=await import(`${root}/modules/channels/channel.input.js`);
const {SecretsService}=await import(`${root}/common/secrets.service.js`);
process.env.ENCRYPTION_KEY??='ef'.repeat(32);
process.env.CHANNEL_ALLOWED_HOSTS='127.0.0.1';
const secrets=new SecretsService();
const base={type:1,name:'config fixture',base_url:'http://127.0.0.1/v1',key:'fixture-only',models:'fixture',group:'default'};
test('active unimplemented thinking conversion is rejected instead of saved as effective',()=>{
  assert.throws(()=>parseChannelInput({...base,setting:'{"thinking_to_content":true}'},secrets),error=>error.getStatus()===501);
});
test('source disabled settings and Go parameter deletes preserve ciphertext and metadata',()=>{
  const channel=parseChannelInput({...base,setting:'{"thinking_to_content":false,"proxy":""}',param_override:'{"operations":[{"mode":"delete","path":"temperature"}]}',group:'default,aiflow-seed-lite-test'},secrets);
  assert.deepEqual(channel.group_names,['default','aiflow-seed-lite-test']);
  assert.equal(secrets.decrypt(channel.key_ciphertext),'fixture-only');
  assert.equal(channel.payload.setting.thinking_to_content,false);
});
