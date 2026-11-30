import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
const root=process.env.PRICING_DIST??'../../dist';
const {evaluateBillingExpression}=await import(`${root}/modules/pricing/expression/runtime.js`);
// 此组公开golden来自原版Go pkg/billingexpr/testdata，许可见pricing/UPSTREAM-LICENSE。
const fixtures=JSON.parse(await readFile(new URL('../fixtures/pricing/frontend_simulation.json',import.meta.url),'utf8'));
for(const fixture of fixtures)test(`Go shared expression fixture: ${fixture.name}`,()=>{
 const result=evaluateBillingExpression(fixture.expression,{tokens:fixture.tokens,request:{body:fixture.body??{},headers:fixture.headers??{}},usage:fixture.usage,imageCount:fixture.imageCount,now:new Date('2026-11-30T00:00:00Z')});
 assert.equal(result.status,'success',JSON.stringify(result));
 assert.ok(Math.abs(result.cost-fixture.cost)<1e-9,`${result.cost} != ${fixture.cost}`);
 assert.equal(result.matchedTier,fixture.tier);
 if(fixture.billingUnit)assert.equal(result.billingUnit,fixture.billingUnit);
 if(fixture.fixedPrice!==undefined)assert.equal(result.fixedPrice,fixture.fixedPrice);
 if(fixture.matched)assert.deepEqual(result.requestRules.map(rule=>rule.matched),fixture.matched);
});
