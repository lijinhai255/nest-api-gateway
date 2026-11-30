import assert from 'node:assert/strict';
import test from 'node:test';
const root = process.env.GROUP_TEST_DIST ?? '../../dist';
const { resolveGroupPolicy } = await import(`${root}/infrastructure/settings/group-policy.js`);

test('Go usable groups include public groups and own group without a root bypass', () => {
  const policy = resolveGroupPolicy({ GroupRatio: '{"default":1,"vip":0.5,"seed-test":1}' }, 'seed-test');
  assert.deepEqual(policy.groups, { default: { desc: 'Default group', ratio: 1 }, vip: { desc: 'VIP group', ratio: 0.5 }, 'seed-test': { desc: 'User group', ratio: 1 } });
  assert.equal(resolveGroupPolicy({ GroupRatio: '{"default":1,"internal":1}' }, 'default').selectable.includes('internal'), false);
});
test('special plus/minus groups, group overrides and Go own-group readdition are applied', () => {
  const policy = resolveGroupPolicy({ GroupRatio: '{"default":1,"vip":1,"seed-test":1,"internal":2}', UserUsableGroups: '{"default":"Public","vip":"VIP"}', GroupGroupRatio: '{"seed-test":{"internal":0.25}}', 'group_ratio_setting.group_special_usable_group': '{"seed-test":{"-:default":"","+:internal":"Internal","-:seed-test":""}}' }, 'seed-test');
  assert.deepEqual(policy.groups, { vip: { desc: 'VIP', ratio: 1 }, internal: { desc: 'Internal', ratio: 0.25 }, 'seed-test': { desc: 'User group', ratio: 1 } });
});
test('auto groups require explicit visibility and deduplicate authorized rated groups', () => {
  const policy = resolveGroupPolicy({ GroupRatio: '{"default":1,"vip":1,"hidden":1}', UserUsableGroups: '{"default":"Default","vip":"VIP","auto":"Auto"}', AutoGroups: '["vip","hidden","vip","missing","auto","default"]' }, 'default');
  assert.deepEqual(policy.autoGroups, ['vip', 'default']); assert.deepEqual(policy.groups.auto, { desc: 'Auto', ratio: 'auto' });
});
test('malformed source settings and unsafe ratios fail closed', () => {
  assert.throws(() => resolveGroupPolicy({ GroupRatio: '{broken' }, 'default'));
  assert.throws(() => resolveGroupPolicy({ GroupRatio: '{"default":-1}' }, 'default'));
  assert.throws(() => resolveGroupPolicy({ UserUsableGroups: '{"default":true}' }, 'default'));
});
