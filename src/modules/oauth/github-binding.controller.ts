import { Controller, Delete, Header, Param, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { GithubOAuthService } from './github-oauth.service.js';
import {adminSecurityFailure,adminBindingClearSuccess} from '../security/admin-user-security.protocol.js';
/** 已实现GitHub/email管理员清除宿主；不实现自助解绑或其它provider登录。 */
@ApiTags('Account binding administration')
@ApiBearerAuth('session')
@Controller('api/user')
export class GithubBindingController {
    /** @param github 原会话/proof/身份锁下的GitHub操作。 */ constructor(private readonly github: GithubOAuthService) { }
    /** @param req Admin10及精确目标proof。 @param id 未解析路由ID，认证先行。 @param bindingType 原内置type，由宿主按Go规范化。 @returns 来源成功无data或安全业务200；认证/存储错误原样抛出。 */
    @Delete(':id/bindings/:binding_type')
    @Header('Cache-Control', 'no-store')
    @ApiOperation({ summary: 'Admin clears implemented GitHub/email binding with exact target proof' })
    @ApiHeader({ name: 'X-Security-Proof', required: true, description:'admin.user.binding.clear with exact {user_id,binding_type}; only after source target/hierarchy checks' })
    @ApiParam({name:'binding_type',enum:['github','email'],description:'Implemented binding hosts; clearing preserves sessions and authentication version.'})
    @ApiResponse({ status: 200, schema: { type: 'object', properties: { success: { type: 'boolean' }, message: { type: 'string' } } } })
    async clear(@Req() req:Request,@Param('id') id:string,@Param('binding_type') bindingType:string){
        try{await this.github.clearBinding(req,id,bindingType);return adminBindingClearSuccess();}
        catch(error){const failure=adminSecurityFailure(error);if(failure)return failure;throw error;}
    }
}
