import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

/** 未实现工具必须先红灯；测试只使用纯源码样本，不执行Go/插件。 */
const audit = await import('../../scripts/audit-go-dynamic-routes.mjs');

test('host protocol literal table expands methods and preserves protocol operation evidence', () => {
  const source = `const ProtocolImage="images"\nvar hostProtocols=[]HostProtocolDefinition{
    {Name: ProtocolImage, Operations: []HostProtocolOperation{
      {Name:"content", Methods: []string{http.MethodGet,http.MethodHead}, Path:"/v1/files/:id"},
    }},
  }`;
  assert.deepEqual(audit.hostProtocolRoutes(source).map(row => [row.protocol,row.operation,row.method,row.path]), [['images','content','GET','/v1/files/:id'],['images','content','HEAD','/v1/files/:id']]);
});

test('host handler evidence keeps shared cases and source middleware order',()=>{
  const evidence=audit.hostHandlerEvidence('switch name {\ncase "image.create", "image.edit":\n return []gin.HandlerFunc{middleware.TokenAuth(), middleware.Distribute()}\ndefault: return nil\n}');
  assert.deepEqual(evidence['image.create'].middleware_calls,['middleware.TokenAuth','middleware.Distribute']);
  assert.deepEqual(evidence['image.edit'],evidence['image.create']);
});

test('plugin literal constants expand declared and key-prefixed bindings without running JavaScript', () => {
  globalThis.__routeAuditExecuted = false;
  const source = `globalThis.__routeAuditExecuted=true; const MODEL='sample'; export const meta={key:'demo',version:'1.0.0',models:[MODEL],routes:[{method:'GET',path:'/v1/tasks/:id',type:'query'},{method:'POST',path:'/demo/jobs',type:'submit'}],protocols:['openai_video']};`;
  const parsed = audit.pluginMetadata(source,'plugins/tasks/demo/plugin.js');
  assert.equal(globalThis.__routeAuditExecuted,false);
  assert.deepEqual(parsed.models,['sample']);
  assert.deepEqual(audit.pluginBindings(parsed).map(row=>[row.method,row.path,row.pinned,row.own_prefix]),[['GET','/v1/tasks/:id',false,false],['GET','/demo/v1/tasks/:id',true,false],['POST','/demo/jobs',false,true]]);
});

test('unsupported computed metadata fails explicitly and never executes it', () => {
  assert.throws(()=>audit.pluginMetadata(`export const meta={key:'demo',routes:dangerous()};`,'sample.js'),/nonliteral|unsupported/iu);
});

test('explicit key copy suppresses duplicate pinned binding by Gin parameter shape', () => {
  const parsed=audit.pluginMetadata(`export const meta={key:'demo',routes:[{method:'GET',path:'/jobs/:job',type:'query'},{method:'GET',path:'/demo/jobs/:id',type:'query'}]};`,'sample.js');
  assert.equal(audit.pluginBindings(parsed).length,2);
});

test('source metadata array concat and Object.keys are interpreted only over literal data', () => {
  const parsed=audit.pluginMetadata(`const DATA={one:1,two:2}; const EXTRA=['three']; export const meta={key:'demo',models:Object.keys(DATA).concat(EXTRA),routes:[]};`,'sample.js');
  assert.deepEqual(parsed.models,['one','two','three']);
  assert.throws(()=>audit.pluginMetadata(`const DATA=getSecret(); export const meta={key:'demo',models:Object.keys(DATA),routes:[]};`,'sample.js'),/nonliteral/iu);
  assert.deepEqual(audit.pluginMetadata(`const BASE='/jobs/'; export const meta={key:'demo',routes:[{method:'GET',path:BASE+':id',type:'query'}]};`,'sample.js').routes[0].path,'/jobs/:id');
});

/** 防止新文件的父级符号链接绕过Go源码只读输出边界。 */
test('CLI rejects an output parent symlink into the source tree before reading git metadata', async () => {
  const root=await mkdtemp(join(tmpdir(),'go-dynamic-audit-'));
  try {
    await mkdir(join(root,'source'));await symlink(join(root,'source'),join(root,'linked'));
    const result=spawnSync(process.execPath,['scripts/audit-go-dynamic-routes.mjs','--go-source',join(root,'source'),'--out',join(root,'linked','new.json')],{encoding:'utf8'});
    assert.equal(result.status,1);assert.match(result.stderr,/outside the read-only Go source/iu);
  }finally{await rm(root,{recursive:true,force:true});}
});

test('runtime evidence must match source commit host operations and factory bindings',()=>{
  const source={source:{commit:'baseline'},host_protocol_routes:[{method:'POST',path:'/v1/jobs'}],plugin_route_candidates:[{plugin:'demo',method:'POST',path:'/demo/jobs',pinned:false,own_prefix:true}]};
  const runtime={source_commit:'baseline',host_protocol_routes:[{method:'POST',path:'/v1/jobs'}],scenarios:[{name:'factory',bindings:[...source.plugin_route_candidates],groups:[{}],inner_registrations:[{}]}]};
  assert.doesNotThrow(()=>audit.verifyRuntimeInventory(source,runtime));
  assert.throws(()=>audit.verifyRuntimeInventory(source,{...runtime,source_commit:'changed'}),/commit/iu);
  assert.throws(()=>audit.verifyRuntimeInventory(source,{...runtime,host_protocol_routes:[]}),/host/iu);
  assert.throws(()=>audit.verifyRuntimeInventory(source,{...runtime,scenarios:[{...runtime.scenarios[0],bindings:[]}]}),/binding/iu);
});
