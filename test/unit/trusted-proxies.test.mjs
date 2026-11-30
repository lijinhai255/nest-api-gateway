import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
const { configureTrustedProxies }=await import(process.env.TRUST_TEST_MODULE??'../../dist/common/trusted-proxies.js');
/** 验证实际Express从右到左信任链，外部伪造最左侧地址不能突破首个不信任跳。 */
test('trusted proxy settings preserve Go private ranges, none and custom CIDR behavior',()=>{
 const app=express(); configureTrustedProxies(app);
 const trust=app.get('trust proxy fn');
 assert.equal(trust('127.0.0.1'),true);assert.equal(trust('172.18.0.2'),true);assert.equal(trust('203.0.113.4'),false);assert.equal(trust('fc00::1'),true);
 configureTrustedProxies(app,'none');assert.equal(app.get('trust proxy fn')('127.0.0.1'),false);
 configureTrustedProxies(app,'192.0.2.0/24, 2001:db8::/32');assert.equal(app.get('trust proxy fn')('192.0.2.8'),true);assert.equal(app.get('trust proxy fn')('127.0.0.1'),false);
 assert.throws(()=>configureTrustedProxies(app,'invalid-proxy'));
});
