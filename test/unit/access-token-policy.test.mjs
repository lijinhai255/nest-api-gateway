import assert from 'node:assert/strict';
import test from 'node:test';
const compiledRoot = process.env.SECURITY_TEST_DIST ?? '../../dist';
const { accessTokenRouteRule, normalizeTokenScopes, accessTokenCatalog } = await import(`${compiledRoot}/modules/security/access-token-policy.js`);

/** 独立权限规则验证：scope不替代控制器owner/role检查，未知路由不能自动放行。 */
test('PAT routes prefer literal rules and fail closed on undeclared actions', () => {
  assert.deepEqual(accessTokenRouteRule({ method: 'POST', path: '/api/token/7/key' }), { kind: 'scope', scope: 'api_key:reveal' });
  assert.deepEqual(accessTokenRouteRule({ method: 'GET', path: '/api/token/search' }), { kind: 'scope', scope: 'api_key:read' });
  assert.deepEqual(accessTokenRouteRule({ method: 'GET', path: '/api/user/sessions' }), { kind: 'session' });
  assert.deepEqual(accessTokenRouteRule({ method: 'GET', path: '/api/models/' }), { kind: 'scope', scope: 'model:read' });
  assert.equal(accessTokenRouteRule({ method: 'POST', path: '/api/future-feature' }), undefined);
});

/** Go默认角色目录不把root的敏感授权赋予role10，也不接受未声明scope。 */
test('grants normalize without widening current role permissions', () => {
  assert.deepEqual(normalizeTokenScopes([' profile:read ', 'api_key:read', 'profile:read'], 1), ['api_key:read', 'profile:read']);
  assert.throws(() => normalizeTokenScopes(['user:write'], 1));
  assert.throws(() => normalizeTokenScopes(['channel:secret_view'], 10));
  assert.throws(() => normalizeTokenScopes(['task_plugin:write'], 100));
  assert.deepEqual(normalizeTokenScopes(['task_plugin:bind', 'channel:secret_view'], 100), ['channel:secret_view', 'task_plugin:bind']);
  assert.ok(!accessTokenCatalog(10).flatMap((group) => group.resources).some((resource) => ['audit', 'task_plugin'].includes(resource.resource)));
});

/** Go名称长度按去除首尾空白后的Unicode字符计数，不能用UTF16长度拒绝emoji。 */
test('token names trim first and count Unicode code points', async () => {
  const policy = await import(`${compiledRoot}/modules/security/access-token-policy.js`);
  assert.equal(typeof policy.normalizeAccessTokenName, 'function');
  assert.equal(policy.normalizeAccessTokenName('  ' + '😀'.repeat(64) + '  '), '😀'.repeat(64));
  assert.throws(() => policy.normalizeAccessTokenName('😀'.repeat(65)));
  assert.throws(() => policy.normalizeAccessTokenName('   '));
});
