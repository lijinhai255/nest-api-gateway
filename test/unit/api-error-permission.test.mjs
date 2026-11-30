import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {ForbiddenException} from '@nestjs/common';
const root=process.env.FILTER_TEST_DIST??'../../dist';
const {ApiErrorFilter}=await import(`${root}/common/api-error.filter.js`),{AuthorizationPermissionDenied}=await import(`${root}/modules/authorization/authorization.service.js`);
/** 只验证实际HTTP出口转换，假host不认证/连接数据库，不打印原异常。 */
function output(exception,path){const response={headersSent:false,status(value){this.statusCode=value;return this;},json(value){this.body=value;return this;}};new ApiErrorFilter().catch(exception,{switchToHttp:()=>({getRequest:()=>({path}),getResponse:()=>response})});return{status:response.statusCode,body:response.body};}
test('dedicated management resource denial has exact Go 403 envelope without an invented code',()=>{assert.deepEqual(output(new AuthorizationPermissionDenied(),'/api/audit'),{status:403,body:{success:false,message:'Unauthorized, insufficient privileges'}});});
test('same text on another exception does not trigger type-specific compatibility or drop Auth codes',()=>{assert.deepEqual(output(new ForbiddenException({message:'Unauthorized, insufficient privileges',code:'AUTH_SCOPE_REQUIRED'}),'/api/user'),{status:403,body:{success:false,message:'Unauthorized, insufficient privileges',code:'AUTH_SCOPE_REQUIRED'}});});
test('model endpoints keep the OpenAI error envelope even for the resource denial type',()=>{assert.deepEqual(output(new AuthorizationPermissionDenied(),'/v1/chat/completions'),{status:403,body:{error:{message:'Unauthorized, insufficient privileges',type:'gateway_error',code:'REQUEST_FAILED'}}});});
