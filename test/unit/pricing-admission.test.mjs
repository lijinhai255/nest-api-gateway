import assert from 'node:assert/strict';
import test from 'node:test';
const root = process.env.SIGNED_WALLET_DIST ?? '../../dist';
let admission;
try { admission = await import(`${root}/modules/pricing/pricing.admission.js`); }
catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; }

/** @returns Go默认预耗为true；真正FreeModel和expression预算0不可混同。 */
test('Go free admission preserves the actual pre-consume switch and final billing mode', () => {
  assert.equal(typeof admission?.goPriceAdmission, 'function');
  const fixed = { mode: 'fixed', modelPrice: '0', groupRatio: '1', modelRatio: '0' };
  assert.deepEqual(admission.goPriceAdmission({}, fixed), { source: 'go', freeModelPreConsume: true, freeModel: false, requirePositiveWallet: true });
  assert.equal(admission.goPriceAdmission({ 'quota_setting.enable_free_model_pre_consume': 'false' }, fixed).freeModel, true);
  assert.equal(admission.goPriceAdmission({ 'quota_setting.enable_free_model_pre_consume': 'false' }, { ...fixed, mode: 'expression', expression: 'fixed(0)' }).freeModel, false);
  assert.equal(admission.goPriceAdmission({ 'quota_setting.enable_free_model_pre_consume': 'false' }, { ...fixed, mode: 'expression', groupRatio: '0' }).freeModel, true);
  assert.equal(admission.goPriceAdmission({ 'quota_setting.enable_free_model_pre_consume': 'false' }, { ...fixed, mode: 'ratio' }).freeModel, true);
  assert.equal(admission.goPriceAdmission({}, { mode: 'legacy', legacyInputRate: 0, legacyOutputRate: 0, groupRatio: '1', modelRatio: '0' }).source, 'legacy');
  assert.throws(() => admission.goPriceAdmission({ 'quota_setting.enable_free_model_pre_consume': 'bad' }, fixed));
});
