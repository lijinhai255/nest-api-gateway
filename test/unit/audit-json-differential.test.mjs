import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
const root=process.env.AUDIT_TEST_DIST??'../../dist';
const {projectAuditOther,parseAuditFilter}=await import(`${root}/modules/audit-storage/audit.protocol.js`);
const metadata=JSON.parse(fs.readFileSync(new URL('../fixtures/go-audit-codec-golden.json',import.meta.url),'utf8'));
const pagination=JSON.parse(fs.readFileSync(new URL('../fixtures/go-audit-pagination-golden.json',import.meta.url),'utf8'));
/** 原Go数字词法只用于比较，不先经过IEEE754舍入；JSON对象键顺序不属于数据契约。 */
class NumberLexeme{constructor(text){this.text=text;}}
/** @param text 原Go/Node已编码JSON。 @returns 保留数字词法、字段类型和值的可比较表示，不比较object键序或转义风格。 */
function canonical(text){const value=JSON.parse(text,(_key,item,context)=>typeof item==='number'?new NumberLexeme(context.source):item);const visit=item=>item instanceof NumberLexeme?['number',item.text]:Array.isArray(item)?['array',item.map(visit)]:item&&typeof item==='object'?['object',Object.keys(item).sort().map(key=>[key,visit(item[key])])]:[typeof item,item];return JSON.stringify(visit(value));}
/** 真Go输出是期望值；没有把Node实现行为再复制为测试期望。 */
test('Go production AuditOther codec differential preserves typed state and RawMessage values',async suite=>{
 for(const vector of metadata.cases)for(const golden of vector.views)await suite.test(`${vector.name}/${golden.view}`,()=>{
  if(golden.scan_error||golden.marshal_error){assert.throws(()=>projectAuditOther(vector.input,golden.view),error=>error.message==='Invalid stored audit metadata');return;}
  const expected=Buffer.from(golden.output_base64,'base64').toString('utf8'),actual=JSON.stringify(projectAuditOther(vector.input,golden.view));
  assert.equal(canonical(actual),canonical(expected));
 });
});
/** Go Atoi兼容分支会使用溢出时的饱和值；时间过滤的ParseInt仍拒绝溢出。 */
test('Go production pagination differential preserves two-stage Atoi compatibility',()=>{
 for(const vector of pagination.cases){if(vector.error){assert.throws(()=>parseAuditFilter(vector.query,null),undefined,vector.name);}else{const actual=parseAuditFilter(vector.query,null);assert.equal(actual.page,vector.page,vector.name);assert.equal(actual.pageSize,vector.page_size,vector.name);}}
 for(const value of ['9223372036854775808','-9223372036854775809'])assert.throws(()=>parseAuditFilter({start_timestamp:value},null));
});
