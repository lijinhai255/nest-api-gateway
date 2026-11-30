import assert from 'node:assert/strict';
import test from 'node:test';
const {accessTokenRouteRule}=await import(`${process.env.ADMIN_ENTRY_TEST_DIST??'../../dist'}/modules/security/access-token-policy.js`);
/** Go middleware/access_token_routes.go45/286及resolver341直接以精确key查表，两个GET不是同一scope。 */
test('Go model reference path and metadata collection keep their distinct PAT permissions',()=>{
 assert.deepEqual(accessTokenRouteRule({method:'GET',path:'/api/models'}),{kind:'scope',scope:'profile:read'});
 assert.deepEqual(accessTokenRouteRule({method:'GET',path:'/api/models/'}),{kind:'scope',scope:'model:read'});
});
/** 仅这两个精确GET区分斜杠，其它已有别名/静态优先级保持原行为。 */
test('model scope exception leaves other trailing aliases and literal route priority unchanged',()=>{
 for(const path of ['/api/vendors','/api/vendors/'])assert.deepEqual(accessTokenRouteRule({method:'GET',path}),{kind:'scope',scope:'model:read'});
 for(const path of ['/api/models','/api/models/'])assert.deepEqual(accessTokenRouteRule({method:'POST',path}),{kind:'scope',scope:'model:write'});
 for(const path of ['/api/log','/api/log/'])assert.deepEqual(accessTokenRouteRule({method:'GET',path}),{kind:'scope',scope:'log:read'});
 assert.deepEqual(accessTokenRouteRule({method:'GET',path:'/api/models/search'}),{kind:'scope',scope:'model:read'});
 assert.deepEqual(accessTokenRouteRule({method:'GET',path:'/api/models/23'}),{kind:'scope',scope:'model:read'});
 assert.equal(accessTokenRouteRule({method:'GET',path:'/api/models//'}),undefined);
});
