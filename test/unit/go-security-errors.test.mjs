import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {ForbiddenException,HttpException,UnauthorizedException} from '@nestjs/common';
const {ApiErrorFilter}=await import('../../dist/common/api-error.filter.js');
/** @param error 真实Nest异常。 @param path 固定测试请求路径。 @param routePath 可选框架匹配模板，用于真实合法别名。 @returns 实际全局filter写出的HTTP状态和完整响应体。 */
function project(error,path='/api/user/2fa/stats',routePath){
 const output={},response={headersSent:false,status(value){output.status=value;return this;},json(value){output.body=value;}};
 new ApiErrorFilter().catch(error,{switchToHttp(){return{getRequest(){return{path,...(routePath?{route:{path:routePath}}:{})};},getResponse(){return response;}};}});return output;
}
/** 固定Go auth.go/secure_verification.go及已实测controller golden的公开信封，不改变任何鉴权决策。 */
test('management auth and step-up errors preserve Go public codes and translation keys',async suite=>{
 await suite.test('anonymous native and invalid PAT credentials share source dashboard unauthorized envelope',()=>{
  const expected={status:401,body:{success:false,message:'Unauthorized, invalid access token',code:'AUTH_UNAUTHORIZED',message_key:'Unauthorized, invalid access token'}};
  assert.deepEqual(project(new UnauthorizedException('Authentication required')),expected);assert.deepEqual(project(new UnauthorizedException('Invalid access token')),expected);
 });
 await suite.test('source AdminAuth role floor keeps its exact status code and translation key',()=>{
  assert.deepEqual(project(new ForbiddenException({code:'AUTH_INSUFFICIENT_PRIVILEGE',message:'Unauthorized, insufficient privileges'})),{status:403,body:{success:false,message:'Unauthorized, insufficient privileges',code:'AUTH_INSUFFICIENT_PRIVILEGE',message_key:'Unauthorized, insufficient privileges'}});
 });
 await suite.test('source verification operations translate errors while proof consumers preserve raw envelopes',()=>{
  for(const[status,code,message]of[[400,'SECURITY_CONTEXT_INVALID','The action details are invalid.'],[403,'SECURITY_PROOF_REQUIRED','Additional verification required'],[403,'SECURITY_ACTION_FORBIDDEN','You do not have permission to perform this action.']]){
   const error=new HttpException({success:false,code,message},status);
   assert.deepEqual(project(error),{status,body:{success:false,code,message}});
   for(const route of ['/api/verify','/api/verify/methods'])assert.deepEqual(project(error,route),{status,body:{success:false,code,message,message_key:message}});
   assert.deepEqual(project(error,'/api/verify/','/api/verify'),{status,body:{success:false,code,message,message_key:message}});
   assert.deepEqual(project(error,'/api/verify/extra','/api/verify/:id'),{status,body:{success:false,code,message}});
  }
 });
 await suite.test('an explicitly supplied matching safe translation key survives without copying arbitrary details',()=>{
  assert.deepEqual(project(new HttpException({code:'CUSTOM_SAFE',message:'Fixed public failure',message_key:'Fixed public failure',private_ciphertext:'must-not-return'},409)),{status:409,body:{success:false,code:'CUSTOM_SAFE',message:'Fixed public failure',message_key:'Fixed public failure'}});
 });
 await suite.test('model protocol and unrelated readonly-key errors retain their own error shapes',()=>{
  assert.deepEqual(project(new UnauthorizedException('Authentication required'),'/v1/chat/completions'),{status:401,body:{error:{message:'Authentication required',type:'gateway_error',code:'REQUEST_FAILED'}}});
  assert.deepEqual(project(new UnauthorizedException('Invalid Bearer token'),'/api/usage/token'),{status:401,body:{success:false,message:'Invalid Bearer token',code:'REQUEST_FAILED'}});
  assert.deepEqual(project(new UnauthorizedException('Authentication required'),'/api/user/auth/refresh'),{status:401,body:{success:false,message:'Authentication required',code:'REQUEST_FAILED'}});
  assert.deepEqual(project(new UnauthorizedException('Authentication required'),'/api/user/auth/refresh/','/api/user/auth/refresh'),{status:401,body:{success:false,message:'Authentication required',code:'REQUEST_FAILED'}});
  assert.deepEqual(project(new UnauthorizedException('Authentication required'),'/api/user/refresh/','/api/user/refresh'),{status:401,body:{success:false,message:'Authentication required',code:'REQUEST_FAILED'}});
  assert.equal(project(new UnauthorizedException('Authentication required'),'/api/user/auth/refresh/extra','/api/user/auth/:id/extra').body.code,'AUTH_UNAUTHORIZED');
 });
 await suite.test('unknown driver failures and unsupported capabilities are not given invented Go security metadata',()=>{
  assert.deepEqual(project(new Error('postgres://private-secret')), {status:500,body:{success:false,message:'Internal server error',code:'REQUEST_FAILED'}});
  assert.deepEqual(project(new HttpException('Host not implemented',501)),{status:501,body:{success:false,message:'Host not implemented',code:'FEATURE_NOT_SUPPORTED'}});
 });
});
