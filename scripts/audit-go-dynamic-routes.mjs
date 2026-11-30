import { readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { resolve, dirname, basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { assertOutputOutsideSource } from './audit-go-router.mjs';

/** HTTP常量只接受Go net/http的固定方法名，不执行表达式。 */
const httpMethods = Object.fromEntries(['Get','Post','Put','Patch','Delete','Head','Options','Connect','Trace'].map(name=>[`http.Method${name}`,name.toUpperCase()]));

/**
 * 仅对host registry复合字面量分词；保留位置，不执行Go。
 * @param source 固定Go表文件。
 * @returns 字符串/标识符/括号token及行号；未知语法由后续解析显式拒绝。
 */
function goTokens(source) {
  // tokens保存源位置；pattern逐字推进，不能跳过不理解的表达式。
  const tokens=[];
  const pattern=/\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|`[^`]*`|[A-Za-z_][\w.]*(?!\w)|\d+|./gy;
  let line=1;
  for(const match of source.matchAll(pattern)) {
    const text=match[0];
    if(!/^\s|^\/\//u.test(text)&&!text.startsWith('/*')) tokens.push({text,line});
    line+=(text.match(/\n/gu)??[]).length;
  }
  return tokens;
}

/**
 * 展开固定HostProtocols表；仅支持来源使用的Go复合字面量。
 * @param source pluginkit/routing.go源码。
 * @returns 每个protocol/operation/method一项，不把provider绑定或业务成功作为已知事实。
 * @throws 未识别表语法/方法/路径时拒绝，不能静默丢注册。
 */
export function hostProtocolRoutes(source) {
  // tokens和constants只来自源码字面量，未知引用保留对象而不是猜测字符串。
  const tokens=goTokens(source), constants={...httpMethods};
  for(let index=0;index<tokens.length-3;index++) if(tokens[index].text==='const'&&tokens[index+2].text==='='&&tokens[index+3].text.startsWith('"')) constants[tokens[index+1].text]=JSON.parse(tokens[index+3].text);
  let cursor=tokens.findIndex(token=>token.text==='hostProtocols');
  if(cursor<0||tokens[++cursor]?.text!=='=')throw new Error('Host protocol literal table is missing');
  cursor++;
  /** @returns 递归复合字面量值；没有函数调用/循环解释器。 */
  function value() {
    const token=tokens[cursor++];
    if(!token)throw new Error('Unterminated host protocol table');
    if(token.text==='['){if(tokens[cursor++]?.text!==']')throw new Error('Unsupported Go array type');cursor++;return value();}
    if(token.text==='{') {
      const keyed=tokens[cursor+1]?.text===':', output=keyed?{__line:token.line}:[];
      while(tokens[cursor]?.text!=='}') {
        if(keyed){const key=tokens[cursor++].text;if(tokens[cursor++]?.text!==':')throw new Error('Unsupported Go keyed literal');output[key]=value();}
        else output.push(value());
        if(tokens[cursor]?.text===',')cursor++;else if(tokens[cursor]?.text!=='}')throw new Error('Unsupported Go literal expression');
      }
      cursor++;return output;
    }
    if(token.text.startsWith('"'))return JSON.parse(token.text);
    if(token.text.startsWith('`'))return token.text.slice(1,-1);
    if(tokens[cursor]?.text==='{')return value();
    return constants[token.text]??{unresolved_reference:token.text};
  }
  // definitions是纯表；每个method/path必须已解析为确定字符串才能输出。
  const definitions=value(), routes=[];
  if(!Array.isArray(definitions))throw new Error('Host protocol table is not an array');
  for(const definition of definitions) for(const operation of definition.Operations??[]) for(const method of operation.Methods??[]) {
    if(typeof definition.Name!=='string'||typeof operation.Name!=='string'||!Object.values(httpMethods).includes(method)||typeof operation.Path!=='string')throw new Error('Unresolved host protocol registration');
    routes.push({protocol:definition.Name,operation:operation.Name,method,path:operation.Path,source:{file:'pluginkit/routing.go',line:operation.__line}});
  }
  return routes;
}

/**
 * 读取固定resolver的case与中间件证据，不执行处理器；闭包内部业务仍单列未验证。
 * @param source task-plugin-protocol-router.go源码。
 * @returns protocol.operation到来源case行号和middleware调用名的映射。
 */
export function hostHandlerEvidence(source) {
  // cases按Go switch case边界分段；名称仅接受带引号的固定protocol.operation。
  const cases=[...source.matchAll(/\bcase\s+((?:"[^"\n]+"\s*,?\s*)+):/gu)], evidence={};
  for(let index=0;index<cases.length;index++) {
    const entry=cases[index], body=source.slice(entry.index,cases[index+1]?.index??source.indexOf('\n\tdefault:',entry.index));
    const middleware=[...body.matchAll(/middleware\.([A-Za-z_]\w*)\(/gu)].map(match=>`middleware.${match[1]}`);
    for(const name of entry[1].matchAll(/"([^"\n]+)"/gu))evidence[name[1]]={source:{file:'router/task-plugin-protocol-router.go',line:source.slice(0,entry.index).split('\n').length},middleware_calls:middleware,handler_behavior:'Resolver source only; no business handler request was executed'};
  }
  return evidence;
}

/**
 * 静态读取插件元数据中与路由有关的字段，不import/eval插件。
 * @param source 内置或合成插件源码。
 * @param file 证据相对路径。
 * @returns 常量展开后的路由字段和导出名；不声称通过Go编译/能力校验。
 * @throws getter/call/computed等未支持表达式必须显式失败。
 */
export function pluginMetadata(source,file) {
  // tree仅是TypeScript解析树，constants保存顶层const初始化节点，exports只记录声明名。
  const tree=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS), constants=new Map(), exports=[];
  if(tree.parseDiagnostics.length)throw new Error(`Unsupported JavaScript syntax in ${file}`);
  for(const statement of tree.statements) {
    if(ts.isVariableStatement(statement)&&(statement.declarationList.flags&ts.NodeFlags.Const)) for(const declaration of statement.declarationList.declarations) if(ts.isIdentifier(declaration.name)&&declaration.initializer) constants.set(declaration.name.text,declaration.initializer);
    if(statement.modifiers?.some(modifier=>modifier.kind===ts.SyntaxKind.ExportKeyword)) {
      if(ts.isVariableStatement(statement))for(const declaration of statement.declarationList.declarations)if(ts.isIdentifier(declaration.name))exports.push(declaration.name.text);
      if(ts.isFunctionDeclaration(statement)&&statement.name)exports.push(statement.name.text);
    }
  }
  /** @param node 常量表达式节点。 @param seen 循环引用检测。 @returns JSON字面量值；不执行用户代码。 */
  function literal(node,seen=new Set()) {
    if(ts.isStringLiteral(node)||ts.isNoSubstitutionTemplateLiteral(node))return node.text;
    if(ts.isNumericLiteral(node))return Number(node.text);
    if(node.kind===ts.SyntaxKind.TrueKeyword)return true;if(node.kind===ts.SyntaxKind.FalseKeyword)return false;if(node.kind===ts.SyntaxKind.NullKeyword)return null;
    if(ts.isIdentifier(node)&&constants.has(node.text)&&!seen.has(node.text))return literal(constants.get(node.text),new Set([...seen,node.text]));
    if(ts.isPrefixUnaryExpression(node)&&node.operator===ts.SyntaxKind.MinusToken){const number=literal(node.operand,seen);if(typeof number==='number')return-number;}
    if(ts.isBinaryExpression(node)&&node.operatorToken.kind===ts.SyntaxKind.PlusToken){const left=literal(node.left,seen),right=literal(node.right,seen);if(typeof left==='string'&&typeof right==='string')return left+right;}
    if(ts.isArrayLiteralExpression(node))return node.elements.flatMap(element=>ts.isSpreadElement(element)?literal(element.expression,seen):[literal(element,seen)]);
    if(ts.isObjectLiteralExpression(node)) {
      const output=Object.create(null);
      for(const property of node.properties) {
        if(ts.isSpreadAssignment(property)){Object.assign(output,literal(property.expression,seen));continue;}
        if(!ts.isPropertyAssignment(property)||!ts.isIdentifier(property.name)&&!ts.isStringLiteral(property.name))throw new Error(`Unsupported nonliteral metadata property: ${file}`);
        output[property.name.text]=literal(property.initializer,seen);
      }
      return output;
    }
    // 仅解释源码确实使用的两种数据运算；不调用插件函数、getter或运行期Object实现。
    if(ts.isCallExpression(node)&&ts.isPropertyAccessExpression(node.expression)) {
      const access=node.expression;
      if(ts.isIdentifier(access.expression)&&access.expression.text==='Object'&&access.name.text==='keys'&&!constants.has('Object')&&node.arguments.length===1) {
        const object=literal(node.arguments[0],seen);
        if(object&&typeof object==='object'&&!Array.isArray(object))return Object.keys(object);
      }
      if(access.name.text==='concat') {
        const array=literal(access.expression,seen);
        if(Array.isArray(array))return array.concat(...node.arguments.map(argument=>literal(argument,seen)));
      }
    }
    throw new Error(`Unsupported nonliteral metadata expression: ${file}:${tree.getLineAndCharacterOfPosition(node.pos).line+1}`);
  }
  // root只接受meta对象声明；selected不读取图标、样本、凭证提示等无关元数据。
  const root=constants.get('meta'), selected={};
  if(!root||!ts.isObjectLiteralExpression(root)||!exports.includes('meta'))throw new Error(`Unsupported nonliteral exported meta: ${file}`);
  for(const property of root.properties) {
    if(!ts.isPropertyAssignment(property)||!ts.isIdentifier(property.name)&&!ts.isStringLiteral(property.name))throw new Error(`Unsupported nonliteral meta root: ${file}`);
    if(['key','version','channelTypes','models','routes','protocols'].includes(property.name.text))selected[property.name.text]=literal(property.initializer);
  }
  if(typeof selected.key!=='string'||!Array.isArray(selected.routes??[]))throw new Error(`Invalid route metadata: ${file}`);
  return {...selected,routes:selected.routes??[],protocols:selected.protocols??[],models:selected.models??[],channelTypes:selected.channelTypes??[],exports:exports.sort(),source:{file,line:tree.getLineAndCharacterOfPosition(root.pos).line+1}};
}

/** @param path 插件路径。 @returns 与Go declared-copy去重相同的参数shape；不做路由匹配。 */
function shape(path){return path.split('/').map(segment=>segment.startsWith(':')?':':segment.startsWith('*')?'*':segment).join('/');}

/**
 * 复现PluginRouteBindings声明地址及/{key}副本，尚未执行host冲突admission。
 * @param plugin 静态元数据。
 * @returns 每条绑定的pinned/own-prefix来源，不把候选当已注册。
 */
export function pluginBindings(plugin) {
  // declared仅按method和参数shape去重显式副本；与Go真实路由group合并另行记录。
  const declared=new Set(plugin.routes.map(route=>`${route.method} ${shape(route.path)}`)), bindings=[];
  for(const route of plugin.routes) {
    if(typeof route.method!=='string'||typeof route.path!=='string'||!Object.values(httpMethods).includes(route.method)||!route.path.startsWith('/'))throw new Error(`Unsupported route in ${plugin.key}`);
    const first=route.path.slice(1).split('/')[0], own=Boolean(first&&plugin.key.startsWith(first));
    bindings.push({...route,plugin:plugin.key,pinned:false,own_prefix:own});
    if(!own&&!declared.has(`${route.method} ${shape('/'+plugin.key+route.path)}`))bindings.push({...route,path:'/'+plugin.key+route.path,plugin:plugin.key,pinned:true,own_prefix:false});
  }
  return bindings;
}

/**
 * 对照隔离Go输出与静态候选；不把任意运行日志当注册证明。
 * @param sourceDocument 本工具生成的纯源清单。
 * @param runtimeDocument 指定archive构建的Go注册矩阵。
 * @returns commit、host方法/路径、默认工厂绑定及inner/group数量吻合时完成。
 * @throws 证据缺失或不吻合时拒绝，不更新基线或隐藏差异。
 */
export function verifyRuntimeInventory(sourceDocument,runtimeDocument) {
  if(runtimeDocument.source_commit!==sourceDocument.source.commit)throw new Error('Runtime source commit differs');
  // rows固定排序后只比较已知路由投影，避免生成时间/Go符号名被误当路径证据。
  const rows=(items,fields)=>items.map(item=>JSON.stringify(fields.map(field=>item[field]))).sort();
  if(JSON.stringify(rows(sourceDocument.host_protocol_routes,['method','path']))!==JSON.stringify(rows(runtimeDocument.host_protocol_routes??[],['method','path'])))throw new Error('Runtime host protocol registrations differ');
  const factory=runtimeDocument.scenarios?.find(scenario=>scenario.name==='factory');
  if(!factory||JSON.stringify(rows(sourceDocument.plugin_route_candidates,['plugin','method','path','pinned','own_prefix']))!==JSON.stringify(rows(factory.bindings??[],['plugin','method','path','pinned','own_prefix'])))throw new Error('Runtime factory bindings differ');
  for(const scenario of runtimeDocument.scenarios)if(scenario.groups?.length!==scenario.inner_registrations?.length)throw new Error('Runtime inner engine/group registrations differ');
}

/** @param file 源文件内容。 @returns 输入字节SHA256，不带机器路径或时间戳。 */
function hash(file){return createHash('sha256').update(file).digest('hex');}

/**
 * 生成纯源码候选清单；原静态基线不覆盖，输出必须在Go树之外。
 * @returns 确定性JSON写入/检查结束；没有执行Go/JS插件、连接DB或发出网络请求。
 */
async function main() {
  // source/out使用realpath保证输出保护；git只读commit和相关源文件dirty状态。
  const args=process.argv.slice(2), option=name=>args[args.indexOf(name)+1], source=option('--go-source'), out=option('--out');
  if(!args.includes('--go-source')||!args.includes('--out'))throw new Error('Usage: --go-source <checkout> --out <json> [--expect-commit <sha>] [--check]');
  const directory=await realpath(resolve(source)), target=await realpath(resolve(out)).catch(async error=>{if(error.code!=='ENOENT')throw error;return resolve(await realpath(dirname(resolve(out))),basename(out));});
  assertOutputOutsideSource(directory,target);
  const git=parameters=>{const result=spawnSync('git',['-C',directory,...parameters],{encoding:'utf8'});if(result.status!==0)throw new Error('Cannot read source git metadata');return result.stdout.trim();};
  const commit=git(['rev-parse','HEAD']);if(args.includes('--expect-commit')&&option('--expect-commit')!==commit)throw new Error('Source commit mismatch');
  const hashes={}, texts={};
  const read=async name=>{const text=await readFile(resolve(directory,name),'utf8');hashes[name]=hash(text);texts[name]=text;return text;};
  const host=hostProtocolRoutes(await read('pluginkit/routing.go')), plugins=[];
  for(const entry of (await readdir(resolve(directory,'plugins/tasks'),{withFileTypes:true})).filter(entry=>entry.isDirectory()).sort((a,b)=>a.name.localeCompare(b.name,'en'))) {
    const file=`plugins/tasks/${entry.name}/plugin.js`;plugins.push(pluginMetadata(await read(file),file));
  }
  for(const file of ['router/main.go','router/web-router.go','router/plugin-router.go','router/task-plugin-protocol-router.go','pkg/jsplugin/registry.go','pkg/jsplugin/routing.go','pluginkit/engine.go','plugins/embed.go','middleware/task_plugin.go','main.go'])await read(file);
  const handlers=hostHandlerEvidence(texts['router/task-plugin-protocol-router.go']);
  for(const route of host) {
    route.handler_evidence=handlers[`${route.protocol}.${route.operation}`];
    if(!route.handler_evidence)throw new Error('Host protocol operation has no resolved handler evidence');
    // provider_candidates只按声明protocol名关联；Go会进一步验证hooks/modes/models及当前generation。
    route.provider_candidates=plugins.filter(plugin=>plugin.protocols.some(claim=>(typeof claim==='string'?claim:claim.name)===route.protocol)).map(plugin=>plugin.key);
  }
  const document={schema_version:1,source:{commit,dirty:git(['status','--porcelain','--',...Object.keys(hashes)])!=='',files_sha256:hashes},scope:'Pure source route candidates and fallback rules; not runtime admission, provider readiness or business parity',host_protocol_routes:host,plugins,plugin_route_candidates:plugins.flatMap(pluginBindings),runtime_conditions:['Factory plugins require successful CompilePlugin metadata/hook validation.','TaskPluginEnabled=false removes plugin generations, not fixed host protocol registrations.','Disabled factory keys and enabled active uploaded overrides alter effective plugins; override wins per key.','Generation preparer may reject conflicts, skip unpinned host-owned routes, retain incumbents, and group equal Gin path shapes.','Channels, credentials, model/group/actor policy and handler checks still govern actual requests.'],fallbacks:[{source:{file:'router/plugin-router.go',line:352},kind:'NoMethod',outcome:'405 for a method mismatch on an inner plugin path; not a route',auth:'Inner global dispatch/recovery/body cleanup only; production route TokenAuth chain does not execute on NoMethod.'},{source:{file:'router/web-router.go',line:25},kind:'NoRoute',condition:'FRONTEND_BASE_URL empty, or master node ignores configured frontend URL',outcome:'Plugin dispatch first; otherwise frontend files, API-prefix 404 or SPA',auth:'Fallback AccessTokenAudit is audit, not unconditional login requirement.'},{source:{file:'router/main.go',line:32},kind:'NoRoute',condition:'non-master node and FRONTEND_BASE_URL nonempty',outcome:'Plugin dispatch first; otherwise 301 to frontend URL preserving RequestURI',auth:'Fallback AccessTokenAudit is audit; matched plugin route uses TokenAuth.'}],auth_evidence:{host_resolver:{file:'router/task-plugin-protocol-router.go',line:27},plugin_handler:{file:'router/plugin-router.go',line:108,chain:['pinRoute','NativeRouteCredential(keys...)','TokenAuth()','SystemPerformanceCheck()','ModelRequestRateLimit()','PrepareTaskPluginRoute()','Distribute()','controller.RelayTask']},bootstrap:{file:'main.go',note:'main initializes DB/options/sync/workers and global HTTP middleware; inventory harness never calls main.'}},limitations:['Static plugin literals are not CompilePlugin validation. Unsupported computed relevant metadata must fail rather than execute.','Candidates include host conflicts and duplicate shapes; only isolated Go generation/inner engine output proves admission for an explicit synthetic configuration.','Fallbacks are rules, not additional API operations. No success coverage percentage is derived.']};
  if(args.includes('--runtime'))verifyRuntimeInventory(document,JSON.parse(await readFile(resolve(option('--runtime')),'utf8')));
  const json=JSON.stringify(document,null,2)+'\n';if(args.includes('--check')){if(await readFile(target,'utf8')!==json)throw new Error('Dynamic source inventory differs');}else await writeFile(target,json);
  process.stdout.write(JSON.stringify({commit,host_routes:host.length,plugins:plugins.length,candidate_bindings:document.plugin_route_candidates.length,fallbacks:document.fallbacks.length,runtime_verified:args.includes('--runtime')})+'\n');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)await main();
