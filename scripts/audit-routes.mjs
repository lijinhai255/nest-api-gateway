import { readFile } from 'node:fs/promises';

/**
 * 将命名参数归一为路径形状；不把catch-all误算成实际业务实现。
 * @param path 前端模板或OpenAPI路径。
 * @returns 规范形状，参数名称不参与等价比较。
 */
function shape(path) {
  return path.replace(/\/+$/u, '').replace(/\{[^}]+\}/gu, '{}').replace(/:[^/]+/gu, '{}') || '/';
}

// input 是只读OpenAPI JSON文件或明确的HTTP文档URL，不含任何访问凭证。
const input = process.argv[2];
if (!input) throw new Error('Usage: node scripts/audit-routes.mjs <openapi-json-file-or-url>');
const baseline = JSON.parse(await readFile(new URL('../docs/compatibility/frontend-routes.json', import.meta.url), 'utf8'));
const raw = /^https?:\/\//u.test(input) ? await (async () => { const response = await fetch(input, { signal: AbortSignal.timeout(15000), redirect: 'error' }); if (!response.ok) throw new Error('OpenAPI request failed'); return response.text(); })() : await readFile(input, 'utf8');
const document = JSON.parse(raw);
if (!document.paths || typeof document.paths !== 'object') throw new Error('Invalid OpenAPI document');
const implemented = new Set();
for (const [path, operations] of Object.entries(document.paths)) {
  if (path.includes('*')) continue;
  for (const method of Object.keys(operations)) if (['get', 'post', 'put', 'patch', 'delete'].includes(method)) implemented.add(`${method.toUpperCase()} ${shape(path)}`);
}
// missing 仅表示路由形状缺失，存在路由仍需字段/权限/副作用验收。
const missing = baseline.filter((route) => !implemented.has(`${route.method} ${shape(route.path)}`));
process.stdout.write(`${JSON.stringify({ baseline: baseline.length, present: baseline.length - missing.length, missing: missing.length, openapiOperations: implemented.size, scope: 'Route presence only; behavioral parity requires contract and state-change tests', missingRoutes: missing }, null, 2)}\n`);
