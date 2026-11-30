import assert from 'node:assert/strict';
import test from 'node:test';
// audit导出纯文本解释器，fixture不需要Go工具链或真实源码副作用。
const audit = await import('../../scripts/audit-go-router.mjs').catch(() => ({}));
const source = `package router
func SetRouter(router *gin.Engine) {
 api := router.Group("/api")
 api.Use(middleware.AdminAuth())
 register(api)
 { api := router.Group("/shadow"); api.GET("/open", controller.Open) }
 api.GET("/after", controller.After)
 router.Use(middleware.CORS())
 root := router.Group("/root")
 if configured { root.GET("/conditional", controller.Conditional) } else { root.POST("/alternative", controller.Other) }
 root.Any(runtimePath, controller.Dynamic)
}
func register(parent *gin.RouterGroup) {
 group := parent.Group("/channel")
 group.GET("/image/:id", controller.Image)
 group.Use(middleware.TokenAuth())
 child := group.Group("/child")
 group.Use(middleware.ModelRequestRateLimit())
 child.POST("/submit", middleware.Distribute(), controller.Submit)
 group.POST("/now", controller.Now)
 for _, route := range table { handle(group,route.method,route.path,route.permission,route.handler) }
}
func handle(group *gin.RouterGroup, method, relativePath string, permission authz.Permission, handlers ...gin.HandlerFunc) {
 group.Handle(method,relativePath,append([]gin.HandlerFunc{middleware.RequirePermission(permission)},handlers...)...)
}
var table=[]permissionRoute{
 {method:http.MethodGet,path:"/table/:id",permission:authz.ChannelRead,handler:controller.Read},
}
func plugin(engine *gin.Engine) { engine.Handle(runtimeMethod,runtimePath,runtimeHandlers...) }
// router.POST("/comment-not-a-route",controller.Hidden)
`;
/** @returns fixture静态解析结果；所有路由都保留模板和注册证据。 */
function result() { assert.equal(typeof audit.analyzeGoRouter, 'function', 'missing Go router analyzer'); return audit.analyzeGoRouter({ 'router/main.go': source }, [{ method: 'GET', path: '/api/after' }]); }
test('Group.Use changes only future handlers; child snapshots and local shadows are preserved', () => {
    const parsed = result(), byPath = path => parsed.routes.find(route => route.path === path);
    assert.deepEqual(byPath('/api/channel/image/:id').middleware.map(item => item.expression), ['middleware.AdminAuth()']);
    assert.deepEqual(byPath('/api/channel/child/submit').middleware.map(item => item.expression), ['middleware.AdminAuth()', 'middleware.TokenAuth()', 'middleware.Distribute()']);
    assert.deepEqual(byPath('/api/channel/now').middleware.map(item => item.expression), ['middleware.AdminAuth()', 'middleware.TokenAuth()', 'middleware.ModelRequestRateLimit()']);
    assert.equal(byPath('/shadow/open').middleware.length, 0);
    assert.equal(byPath('/api/after').middleware.length, 1);
    assert.equal(byPath('/root/conditional').middleware[0].expression, 'middleware.CORS()');
    assert.ok(byPath('/root/conditional').conditions.some(item => item.expression === 'configured'));
    assert.ok(byPath('/root/alternative').conditions.some(item => item.expression === '!(configured)'));
    assert.equal(parsed.routes.some(route => route.path.includes('comment-not')), false);
    assert.equal(byPath('/api/after').frontend_match.kind, 'exact-template-shape');
});
test('static route tables and helper arguments produce permission evidence at the table declaration', () => {
    const parsed = result(), route = parsed.routes.find(item => item.path === '/api/channel/table/:id');
    assert.ok(route);
    assert.equal(route.method, 'GET');
    assert.ok(route.middleware.some(item => item.expression === 'middleware.RequirePermission(authz.ChannelRead)'));
    assert.equal(route.handler.expression, 'controller.Read');
    assert.equal(route.source.line, 27);
    assert.ok(route.call_chain.some(item => item.function === 'handle'));
    assert.equal(route.path_kind, 'parameter-template');
});
test('runtime registration, Any and unvisited callbacks stay unresolved without manufactured routes', () => {
    const parsed = result();
    assert.ok(parsed.unknown.some(item => item.registration_api === 'Any' && item.reason.includes('method')));
    assert.ok(parsed.unknown.some(item => item.expression.includes('runtimeMethod') && item.reachability === 'not-statically-traversed'));
    assert.equal(parsed.routes.some(item => item.method === 'ANY' || item.path === 'runtimePath'), false);
    assert.ok(parsed.registration_sites.every(item => item.resolution === 'resolved' || item.resolution === 'unknown'));
});
test('conditional Use cannot become unconditional permission evidence for later routes', () => {
    const parsed = audit.analyzeGoRouter({ 'router/main.go': 'package router\nfunc SetRouter(router *gin.Engine){ group:=router.Group("/conditional"); if locked { group.Use(middleware.UserAuth()) }; group.GET("/after",controller.After) }' });
    const route = parsed.routes.find(item => item.path === '/conditional/after');
    assert.equal(route.middleware_resolution, 'conditional-state-unresolved');
    assert.equal(route.auth_evidence.length, 0);
    assert.ok(parsed.unknown.some(item => item.registration_api === 'Use' && item.conditions.some(condition => condition.expression === 'locked')));
});
test('helper literal path points to declaration caller and proof middleware is preserved as auth evidence', () => {
    const parsed = audit.analyzeGoRouter({ 'router/main.go': source.replace('register(api)', 'register(api)\n handle(api,http.MethodPost,"/proof",authz.ChannelRead,middleware.SecureVerificationRequired(),controller.Proof)') });
    const route = parsed.routes.find(item => item.path === '/api/proof');
    assert.equal(route.source.file, 'router/main.go');
    assert.equal(route.source.line, 6);
    assert.ok(route.auth_evidence.some(item => item.expression === 'middleware.SecureVerificationRequired()'));
});
test('frontend provider variables remain potential matches rather than definite missing or covered calls', () => {
    const parsed = audit.analyzeGoRouter({ 'router/main.go': 'package router\nfunc SetRouter(router *gin.Engine){ router.GET("/api/channel/:id/vllm/status",controller.Status) }' }, [{ method: 'GET', path: '/api/channel/{channelId}/{provider}/status' }]);
    assert.equal(parsed.routes[0].frontend_match.kind, 'dynamic-template-candidate');
    assert.equal(parsed.routes[0].frontend_match.templates.length, 0);
    assert.equal(parsed.routes[0].frontend_match.potential_templates[0].path, '/api/channel/{channelId}/{provider}/status');
});
test('read-only token authentication remains explicit permission evidence', () => {
    const parsed = audit.analyzeGoRouter({ 'router/main.go': 'package router\nfunc SetRouter(router *gin.Engine){ router.GET("/usage",middleware.TokenAuthReadOnly(),controller.Usage) }' });
    assert.equal(parsed.routes[0].auth_evidence[0]?.expression, 'middleware.TokenAuthReadOnly()');
});
test('inventory output can never overwrite the supplied Go source tree', () => {
    assert.equal(typeof audit.assertOutputOutsideSource, 'function');
    assert.throws(() => audit.assertOutputOutsideSource('/checkout/go', '/checkout/go/router/routes.json'));
    assert.throws(() => audit.assertOutputOutsideSource('/checkout/go', '/checkout/go'));
    assert.doesNotThrow(() => audit.assertOutputOutsideSource('/checkout/go', '/checkout/gateway/docs/routes.json'));
});
