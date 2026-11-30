import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
// dist只选择本域独立编译，不覆盖共享输出。
const dist = process.env.CHANNEL_SOURCE_FORM_DIST ?? '../../dist';
const api = await import(`${dist}/common/channel-source-form.js`).catch(error => { if (error.code === 'ERR_MODULE_NOT_FOUND') return {}; throw error; });
test('exports the frozen seven-field channel source form core', () => {
  for (const name of ['captureChannelSourcePatch','projectChannelSource','fingerprintChannelSourceField','decodeChannelSourceForm','channelSourceUpdateWrites','resolveChannelSourceCreate','resolveChannelSourceUpdate','encodeChannelSourceForm','channelSourceFieldChanged']) assert.equal(typeof api[name], 'function', name);
});
// 可独立RED运行导出断言；核心就绪后完整执行行为向量。
if (api.captureChannelSourcePatch) {
  process.env.ENCRYPTION_KEY = 'a'.repeat(64);
  const { SecretsService } = await import(`${dist}/common/secrets.service.js`);
  const cipher = new SecretsService(), identity = { channelId: 7, createdTime: 100 };
  const row = { id: 7, created_time: 100, base_url: 'https://example.invalid', payload: { setting: { system_prompt: 'safe' } } };
  const projection = api.projectChannelSource(row);
  const unknown = api.decodeChannelSourceForm(null, identity, projection, cipher);
  const known = { base_url: { value: null }, openai_organization: { value: '' }, header_override: { value: null }, param_override: { value: '' }, setting: { value: ' {"system_prompt":"safe"} ' }, other: { value: '' }, settings: { value: '{}' } };
  const encoded = () => api.encodeChannelSourceForm(identity, projection, known, cipher);
  const decode = (text, target = projection, who = identity) => api.decodeChannelSourceForm(text, who, target, cipher);
  test('capture preserves own presence and pointer null, scalar null decodes as empty, excluding secrets', () => {
    const input = Object.assign(Object.create(null), { key: 'must-never-capture', key_mode: 'append', setting: null, other: null, settings: '', base_url: '' });
    assert.deepEqual(api.captureChannelSourcePatch(input), { setting: { value: null }, other: { value: '' }, settings: { value: '' }, base_url: { value: '' } });
    assert.deepEqual(api.captureChannelSourcePatch({}), {});
    for (const field of api.CHANNEL_SOURCE_FIELDS) for (const value of [undefined, [], {}, false, 2]) assert.throws(() => api.captureChannelSourcePatch({ [field]: value }), /Invalid channel source form input/);
    assert.throws(() => api.captureChannelSourcePatch(Object.create({ setting: '' })), /Invalid channel source form input/);
    assert.throws(() => api.captureChannelSourcePatch({ setting: 'x'.repeat(32769) }), /Invalid channel source form input/);
    const mutable = { setting: '{"x":1}' }, frozen = api.captureChannelSourcePatch(mutable); mutable.setting = '';
    assert.equal(frozen.setting.value, '{"x":1}'); assert.equal(Object.isFrozen(frozen.setting), true);
  });
  test('Go string decoding replaces lone UTF16 surrogates but preserves ordinary escaped raw text', () => {
    assert.equal(api.captureChannelSourcePatch({ setting: '\ud800' }).setting.value, '\ufffd');
    assert.equal(api.captureChannelSourcePatch({ setting: '\\ud800' }).setting.value, '\\ud800');
    assert.throws(() => api.encodeChannelSourceForm(identity, projection, { setting: { value: '\ud800' } }, cipher), /Channel source form is unavailable/);
  });
  test('legacy unknown never proves equality; exact raw bytes and nil are distinct', () => {
    for (const field of api.CHANNEL_SOURCE_FIELDS) assert.equal(unknown[field].state, 'unknown');
    assert.equal(api.channelSourceFieldChanged(unknown, 'setting', '{}'), true);
    const decoded = decode(encoded());
    assert.equal(api.channelSourceFieldChanged(decoded, 'base_url', null), false);
    assert.equal(api.channelSourceFieldChanged(decoded, 'base_url', ''), true);
    assert.equal(api.channelSourceFieldChanged(decoded, 'setting', '{"system_prompt":"safe"}'), true);
    assert.equal(api.channelSourceFieldChanged(decoded, 'setting', known.setting.value), false);
  });
  test('encrypts every raw value, uses identity/domain separation, and roundtrips immutable knowledge', () => {
    const first = encoded(), second = encoded(); assert.notEqual(first, second);
    assert.equal(first.includes('system_prompt'), false);
    const decoded = decode(first);
    for (const field of api.CHANNEL_SOURCE_FIELDS) assert.deepEqual(decoded[field], { state: 'known', value: known[field].value });
    assert.equal(Object.isFrozen(decoded.setting), true);
    assert.equal(api.encodeChannelSourceForm(identity, projection, {}, cipher), null);
    assert.throws(() => decode(first, projection, { ...identity, channelId: 8 }), /Channel source form is unavailable/);
    assert.throws(() => decode(first, projection, { ...identity, createdTime: 101 }), /Channel source form is unavailable/);
    assert.throws(() => decode(cipher.encrypt('channel-secret-marker')), /Channel source form is unavailable/);
    assert.throws(() => decode(cipher.encrypt(JSON.stringify({ ...JSON.parse(cipher.decrypt(first)), kind: 'other-kind' }))), /Channel source form is unavailable/);
  });
  test('fingerprints only corresponding canonical values; unrelated status/priority/key changes preserve knowledge', () => {
    const text = encoded();
    const unrelated = api.projectChannelSource({ ...row, name: 'new', type: 24, key_ciphertext: 'changed', status: 3, priority: 900, models: ['new'], payload: { ...row.payload, balance: 999, remark: 'new' } });
    assert.deepEqual(decode(text, unrelated), decode(text));
    const drifted = api.projectChannelSource({ ...row, payload: { ...row.payload, setting: { system_prompt: 'changed' } } });
    const result = decode(text, drifted); assert.deepEqual(result.setting, { state: 'unknown', reason: 'projection_changed' });
    assert.deepEqual(result.header_override, { state: 'known', value: null });
    assert.notEqual(api.fingerprintChannelSourceField('setting', projection), api.fingerprintChannelSourceField('settings', projection));
  });
  test('canonical fingerprints ignore object ordering, preserve arrays and model special own names', () => {
    const first = api.projectChannelSource({ ...row, payload: { setting: JSON.parse('{"__proto__":1,"constructor":2,"2":true,"1":false,"a":[1,2]}') } });
    const second = api.projectChannelSource({ ...row, payload: { setting: JSON.parse('{"a":[1,2],"1":false,"2":true,"constructor":2,"__proto__":1}') } });
    assert.equal(api.fingerprintChannelSourceField('setting', first), api.fingerprintChannelSourceField('setting', second));
    const swapped = api.projectChannelSource({ ...row, payload: { setting: JSON.parse('{"__proto__":1,"constructor":2,"2":true,"1":false,"a":[2,1]}') } });
    assert.notEqual(api.fingerprintChannelSourceField('setting', first), api.fingerprintChannelSourceField('setting', swapped));
    assert.equal({}.polluted, undefined);
    const snapshot = api.projectChannelSource(row); row.payload.setting.system_prompt = 'mutation'; assert.equal(snapshot.setting.system_prompt, 'safe'); row.payload.setting.system_prompt = 'safe';
    for (const value of [[], 'text', Infinity, { x: Infinity }, { x: 1n }, new Date()]) assert.throws(() => api.projectChannelSource({ ...row, payload: { setting: value } }), /Channel source form is unavailable/);
    const cycle = {}; cycle.x = cycle; assert.throws(() => api.projectChannelSource({ ...row, payload: { setting: cycle } }), /Channel source form is unavailable/);
  });
  test('bad cipher, version, malformed schema and oversized plaintext are hard failures without secret leakage', () => {
    const envelope = JSON.parse(cipher.decrypt(encoded()));
    for (const value of [{ ...envelope, version: 2 }, { ...envelope, extra: 'secret-marker' }, { ...envelope, fields: { key: { raw: 'secret-marker', projectionFingerprint: 'a'.repeat(64) } } }, { ...envelope, fields: { other: { raw: null, projectionFingerprint: 'a'.repeat(64) } } }, { ...envelope, fields: { setting: { raw: '', projectionFingerprint: 'bad' } } }]) {
      assert.throws(() => decode(cipher.encrypt(JSON.stringify(value))), error => error.message === 'Channel source form is unavailable' && !JSON.stringify(error).includes('secret-marker'));
    }
    assert.throws(() => decode(cipher.encrypt('{"kind":"channel-source-form","kind":"channel-source-form"}')), /Channel source form is unavailable/);
    assert.throws(() => decode(cipher.encrypt('x'.repeat(1048577))), /Channel source form is unavailable/);
    const bad = encoded().split(':'); bad[2] = '0'.repeat(32); assert.throws(() => decode(bad.join(':')), /Channel source form is unavailable/);
    assert.throws(() => decode(''), /Channel source form is unavailable/);
    assert.throws(() => decode(`${encoded()}:ignored-suffix-marker`), /Channel source form is unavailable/);
    assert.throws(() => api.encodeChannelSourceForm(identity, projection, { key: { value: 'marker' } }, cipher), /Channel source form is unavailable/);
  });
  test('strict JSON projection rejects sparse arrays', () => {
    assert.throws(() => api.projectChannelSource({ ...row, payload: { setting: { sparse: new Array(2) } } }), /Channel source form is unavailable/);
  });
  test('malformed previous knowledge fails even on overwritten fields', () => {
    const previous = { ...unknown, setting: { state: 'known', value: null, extra: 'marker' } };
    assert.throws(() => api.resolveChannelSourceUpdate({ previous, submitted: { setting: { value: '{}' } }, before: projection, expectedAfter: projection, storedAfter: projection }), /Channel source form is unavailable/);
  });
  test('Go Update skips nil pointers and zero scalar strings but writes pointer empty strings', () => {
    const request = api.captureChannelSourcePatch({ base_url: null, setting: '', settings: null, other: '', header_override: ' {} ' });
    assert.deepEqual(api.channelSourceUpdateWrites(request), { setting: { value: '' }, header_override: { value: ' {} ' } });
    const previous = decode(encoded());
    const after = api.projectChannelSource({ ...row, payload: { ...row.payload, setting: {}, header_override: {} } });
    const stored = api.resolveChannelSourceUpdate({ previous, submitted: request, before: projection, expectedAfter: after, storedAfter: after });
    assert.equal(stored.setting.value, ''); assert.equal(stored.header_override.value, ' {} '); assert.equal(stored.base_url.value, null); assert.equal(stored.settings.value, '{}');
    const missing = api.resolveChannelSourceUpdate({ previous: unknown, submitted: {}, before: projection, expectedAfter: projection, storedAfter: projection }); assert.deepEqual(missing, {});
    const cleared = api.projectChannelSource({ ...row, payload: { ...row.payload, setting: {} } });
    assert.throws(() => api.resolveChannelSourceUpdate({ previous, submitted: { setting: { value: null } }, before: projection, expectedAfter: cleared, storedAfter: cleared }), /Channel source form is unavailable/);
    assert.throws(() => api.resolveChannelSourceUpdate({ previous, submitted: { setting: { value: '{}' } }, before: projection, expectedAfter: cleared, storedAfter: projection }), /Channel source form is unavailable/);
  });
  test('Create/Update raw knowledge matches real fixed-Go model golden stored values', async () => {
    const fixture = JSON.parse(await readFile(new URL('../fixtures/channel-source-form-go.json', import.meta.url), 'utf8'));
    assert.equal(fixture.source, 'f7561205e2b0da1ce72b885cd917b8baf07ffac0');
    for (const item of fixture.cases) {
      const project = values => api.projectChannelSource({ ...row, base_url: values.base_url ?? 'https://default.invalid', payload: { setting: values.setting ? JSON.parse(values.setting) : {}, settings: values.settings ? JSON.parse(values.settings) : {}, header_override: values.header_override ? JSON.parse(values.header_override) : {}, param_override: values.param_override ? JSON.parse(values.param_override) : {}, other: values.other, openai_organization: values.openai_organization ?? '' } });
      const after = project(item.stored), submitted = api.captureChannelSourcePatch(item.request);
      const stored = item.case.startsWith('create_') ? api.resolveChannelSourceCreate({ submitted, expectedAfter: after, storedAfter: after }) : api.resolveChannelSourceUpdate({ previous: decode(api.encodeChannelSourceForm(identity, project(item.before), Object.fromEntries(api.CHANNEL_SOURCE_FIELDS.map(field => [field,{value:item.before[field]}])),cipher), project(item.before)), submitted, before: project(item.before), expectedAfter: after, storedAfter: after });
      assert.deepEqual(Object.fromEntries(Object.entries(stored).map(([field, fact]) => [field, fact.value])), item.stored, item.case);
    }
  });
}
test('ChannelEntity has an explicit private nullable column excluded from default ORM select', async () => {
  const { ChannelEntity } = await import(`${dist}/infrastructure/database/entities/channel.entities.js`);
  const column = ChannelEntity.options.columns.go_form_ciphertext;
  assert.ok(column, 'private ORM column must exist'); assert.equal(column.type, 'text'); assert.equal(column.nullable, true); assert.equal(column.select, false);
});
