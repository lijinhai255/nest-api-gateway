import { randomUUID } from 'node:crypto';
import { ManualQuotaError } from '../billing/manual-quota.types.js';
import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { id } from '../../common/input.js';
import { AuthService } from '../auth/auth.service.js';
import { UsersService } from './users.service.js';

/** userFields 是前端真实 User 对象白名单，额度均为安全整数。 */
const userFields = { id: { type: 'integer' as const }, username: { type: 'string' as const }, display_name: { type: 'string' as const }, role: { type: 'integer' as const }, status: { type: 'integer' as const }, quota: { type: 'integer' as const, minimum: -Number.MAX_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER }, used_quota: { type: 'integer' as const }, request_count: { type: 'integer' as const }, group: { type: 'string' as const, maxLength: 64 }, email: { type: 'string' as const }, remark: { type: 'string' as const } };
/** userResponse 描述已实现的单用户成功信封。 */
const userResponse = { type: 'object' as const, properties: { success: { type: 'boolean' as const }, message: { type: 'string' as const }, data: { type: 'object' as const, properties: userFields } } };
/** pageResponse 描述列表与搜索共同使用的真实分页信封。 */
const pageResponse = { ...userResponse, properties: { ...userResponse.properties, data: { type: 'object' as const, properties: { items: { type: 'array' as const, items: { type: 'object' as const, properties: userFields } }, total: { type: 'integer' as const }, page: { type: 'integer' as const }, page_size: { type: 'integer' as const } } } } };
/** userForm 描述创建/更新字段；密码只可输入，绝不出现在响应字段。 */
const userForm = { type: 'object' as const, properties: { id: { type: 'integer' as const }, username: { type: 'string' as const, minLength: 3, maxLength: 64 }, display_name: { type: 'string' as const, maxLength: 128 }, password: { type: 'string' as const, format: 'password', minLength: 8, maxLength: 128 }, role: { type: 'integer' as const, enum: [1] }, group: { type: 'string' as const, enum: ['default'] }, email: { type: 'string' as const, maxLength: 254 }, remark: { type: 'string' as const, maxLength: 1024 } } };

/** root 用户管理入口；静态 search/group/catalog 在动态用户 ID 路由前注册。 */
@ApiTags('Users')
@ApiBearerAuth('session')
@Controller('api')
export class UsersController {
  /**
   * 注入实际用户管理服务。
   * @param users root 用户管理服务。
   */
  constructor(private readonly users: UsersService, private readonly auth: AuthService) {}

  /**
   * 修改当前用户偏好或资料；非空密码进入原口令校验和单次 proof 的轮换流程。
   * @param req 本人管理会话。
   * @param body 偏好白名单对象，不接受 id/role/quota 等字段。
   * @returns 保存后的当前用户白名单资料。
   */
  @Put('user/self')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Update own profile/preferences or set first password with account.password.set or rotate with account.password.change proof' })
  @ApiBody({ schema: { type: 'object', additionalProperties: false, properties: { language: { type: 'string', enum: ['zh', 'zh-CN', 'zh-TW', 'zhCN', 'zhTW', 'en', 'fr', 'ru', 'ja', 'vi'] }, sidebar_modules: { type: 'string', maxLength: 32768 }, username: { type: 'string', maxLength: 64 }, display_name: { type: 'string', maxLength: 128 }, password: { type: 'string', minLength: 8, maxLength: 128, format: 'password' }, original_password: { type: 'string', maxLength: 128, format: 'password' } } } })
  @ApiResponse({ status: 200, schema: userResponse })
  async updateSelf(@Req() req: Request, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    await this.auth.requireUser(req);
    await this.auth.limitCritical(req);
    if (body && typeof body === 'object' && !Array.isArray(body) && 'password' in body && body.password !== '') return { success: true, message: '', data: await this.auth.changeOwnPassword(req, res, body as Record<string, unknown>) };
    return { success: true, message: 'Update successful', data: await this.users.updateSelf(req, body) };
  }

  /**
   * 分页查询用户。
   * @param req root 请求。
   * @param query HTTP 分页与排序参数。
   * @returns items/total/page/page_size 信封。
   */
  @Get('user')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'List users (root only), with safe pagination and whitelisted sorting' })
  @ApiQuery({ name: 'p', required: false, type: Number, description: 'One-based page, default 1' })
  @ApiQuery({ name: 'page_size', required: false, type: Number, description: 'Page size, maximum 100, default 10' })
  @ApiQuery({ name: 'sort_by', required: false, enum: ['id', 'username', 'quota', 'group', 'created_at'] })
  @ApiQuery({ name: 'sort_order', required: false, enum: ['asc', 'desc'] })
  @ApiResponse({ status: 200, schema: pageResponse })
  async list(@Req() req: Request, @Query() query: Record<string, string>) { return { success: true, message: '', data: await this.users.list(req, query) }; }

  /**
   * 搜索用户，沿用列表分页契约。
   * @param req root 请求。
   * @param query keyword/group/role/status 和分页条件。
   * @returns 筛选后的用户分页信封。
   */
  @Get('user/search')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Search users by keyword, group, role and status (root only)' })
  @ApiQuery({ name: 'p', required: false, type: Number, description: 'One-based page, default 1' })
  @ApiQuery({ name: 'page_size', required: false, type: Number, description: 'Page size, maximum 100, default 10' })
  @ApiQuery({ name: 'sort_by', required: false, enum: ['id', 'username', 'quota', 'group', 'created_at'] })
  @ApiQuery({ name: 'sort_order', required: false, enum: ['asc', 'desc'] })
  @ApiQuery({ name: 'keyword', required: false, type: String })
  @ApiQuery({ name: 'group', required: false, type: String })
  @ApiQuery({ name: 'role', required: false, type: Number })
  @ApiQuery({ name: 'status', required: false, type: Number })
  @ApiResponse({ status: 200, schema: pageResponse })
  async search(@Req() req: Request, @Query() query: Record<string, string>) { return { success: true, message: '', data: await this.users.list(req, query) }; }

  /**
   * 创建普通账户。
   * @param req root 请求。
   * @param body 必须提供实际用户名和新口令的表单。
   * @returns 新用户资料信封。
   */
  @Post('user')
  @HttpCode(200)
  @ApiOperation({ summary: 'Create an ordinary user with atomic configured signup credit (root only); delegated admins return 501' })
  @ApiBody({ schema: { ...userForm, required: ['username', 'password'] } })
  @ApiResponse({ status: 200, schema: userResponse })
  async create(@Req() req: Request, @Body() body: unknown) { return { success: true, message: '', data: await this.users.create(req, body) }; }

  /**
   * 更新资料，非空新口令还需绑定 proof。
   * @param req root 请求，口令变更携带 X-Security-Proof。
   * @param body 用户 ID 与更新字段。
   * @returns 提交后的用户资料信封。
   */
  @Put('user')
  @HttpCode(200)
  @ApiOperation({ summary: 'Update user profile; password change requires admin.user.update proof and revokes sessions' })
  @ApiBody({ schema: { ...userForm, required: ['id'] } })
  @ApiResponse({ status: 200, schema: userResponse })
  async update(@Req() req: Request, @Body() body: unknown) { return { success: true, message: '', data: await this.users.update(req, body) }; }

  /**
   * 调整额度或启停用户。
   * @param req root 请求，启停必须携带匹配的单次 proof。
   * @param body 目标、动作及额度参数。
   * @returns 原子提交后的用户资料信封。
   */
  @Post('user/manage')
  @HttpCode(200)
  @ApiOperation({ summary: 'Admin (role >=10) adjusts signed wallet quota without proof; root enable/disable still needs proof' })
  @ApiBody({ schema: { type: 'object', required: ['id', 'action'], properties: { id: { type: 'integer', minimum: 1 }, action: { type: 'string', enum: ['add_quota', 'enable', 'disable'] }, mode: { type: 'string', enum: ['add', 'subtract', 'override'] }, value: { type: 'integer', minimum: -Number.MAX_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER } } } })
  @ApiResponse({ status: 200, schema: {oneOf:[userResponse,{type:'object',required:['success','message'],properties:{success:{type:'boolean'},message:{type:'string'}},description:'Go quota branch: business failure is HTTP200 success=false; successful quota change has no data.'}]}})
  async manage(@Req() req: Request, @Body() body: unknown, @Res({passthrough:true}) response:Response) {
    // Go RequestId由服务器生成，客户端同名header不是幂等键。
    const requestId=randomUUID();response.setHeader('X-Oneapi-Request-Id',requestId);
    try{const data=await this.users.manage(req,body,requestId);return{success:true,message:'',...(data===undefined?{}:{data})};}
    catch(error){if(error instanceof ManualQuotaError)return{success:false,message:error.message};throw error;}
  }

  /**
   * 查询唯一已实现分组。
   * @param req root 请求。
   * @returns default 分组数组。
   */
  @Get('group')
  @ApiOperation({ summary: 'List the supported default group (root only)' })
  @ApiResponse({ status: 200, schema: { type: 'object', properties: { success: { type: 'boolean' }, message: { type: 'string' }, data: { type: 'array', items: { type: 'string', enum: ['default'] } } } } })
  async groups(@Req() req: Request) { return { success: true, message: '', data: await this.users.groups(req) }; }

  /**
   * 返回当前有限角色目录。
   * @param req root 请求。
   * @returns 无委派资源的角色目录信封。
   */
  @Get('authz/catalog')
  @ApiOperation({ summary: 'Read root/user role catalog; delegated permission resources are not implemented' })
  @ApiResponse({ status: 200, schema: { type: 'object', properties: { success: { type: 'boolean' }, data: { type: 'object', properties: { resources: { type: 'array', items: { type: 'object' }, maxItems: 0 }, roles: { type: 'array', items: { type: 'object', properties: { key: { type: 'string' }, name: { type: 'string' }, built_in: { type: 'boolean' }, superuser: { type: 'boolean' }, grants: { type: 'object', additionalProperties: true } } } } } } } } })
  async catalog(@Req() req: Request) { return { success: true, message: '', data: await this.users.catalog(req) }; }

  /**
   * 按主键读取用户。
   * @param req root 请求。
   * @param userId HTTP 路径中的用户主键文本。
   * @returns 白名单用户资料信封。
   */
  @Get('user/:id')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Read one user by ID (root only)' })
  @ApiParam({ name: 'id', schema: { type: 'integer', minimum: 1 } })
  @ApiResponse({ status: 200, schema: userResponse })
  async get(@Req() req: Request, @Param('id') userId: string) { return { success: true, message: '', data: await this.users.get(req, id(userId)) }; }

  /**
   * 拒绝破坏账务关联的硬删除。
   * @param req 必须先验证 root 的请求。
   * @returns 不会成功，始终向已授权用户返回 501。
   */
  @Delete('user/:id')
  @ApiOperation({ summary: 'Hard deletion is unsupported (501); use disable to preserve financial data' })
  @ApiResponse({ status: 501, description: 'Financial account deletion is not implemented' })
  async remove(@Req() req: Request) { return this.users.remove(req); }
}
