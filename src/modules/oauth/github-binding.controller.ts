import { Controller, Delete, Header, Param, ParseIntPipe, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { GithubOAuthService } from './github-oauth.service.js';
import { oauthError } from './oauth.types.js';
/** 精确管理员GitHub清除路由，无内置自助解绑或其他provider泛化。 */
@ApiTags('GitHub OAuth')
@ApiBearerAuth('session')
@Controller('api/user')
export class GithubBindingController {
    /** @param github 原会话/proof/身份锁下的GitHub操作。 */ constructor(private readonly github: GithubOAuthService) { }
    /** @param req root与精确目标proof。 @param id 路由用户主键。 @returns 原Go成功无data信封。 */
    @Delete(':id/bindings/github')
    @Header('Cache-Control', 'no-store')
    @ApiOperation({ summary: 'Root clears a GitHub binding using admin.user.binding.clear proof' })
    @ApiHeader({ name: 'X-Security-Proof', required: true })
    @ApiResponse({ status: 200, schema: { type: 'object', properties: { success: { type: 'boolean' }, message: { type: 'string' } } } })
    async clear(
    @Req()
    req: Request,
    @Param('id', ParseIntPipe)
    id: number) { if (!Number.isSafeInteger(id) || id < 1)
        oauthError('INVALID_PARAMETERS', 'Invalid parameters', 400); await this.github.clearBinding(req, id); return { success: true, message: 'success' }; }
}
