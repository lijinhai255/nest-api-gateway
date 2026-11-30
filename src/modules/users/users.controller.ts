import { ManualQuotaError } from '../billing/manual-quota.types.js';
import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiHeader, ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { UserAdministrationError } from './user-admin.input.js';
import { AuthService } from '../auth/auth.service.js';
import { UsersService } from './users.service.js';
import {auditRequestFacts} from '../audit-storage/audit-writer.service.js';
import {AccountLifecycleBusinessError} from '../account-lifecycle/account-lifecycle.policy.js';

/** userFields 是前端真实 User 对象白名单，额度均为安全整数。 */
const userFields = {
  // 基础身份、角色/状态、钱包/累计字段来自serializeUser安全整数白名单。
  id: { type: 'integer' as const }, username: { type: 'string' as const }, display_name: { type: 'string' as const }, role: { type: 'integer' as const }, status: { type: 'integer' as const },
  quota: { type: 'integer' as const, minimum: -Number.MAX_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER }, used_quota: { type: 'integer' as const }, request_count: { type: 'integer' as const }, group: { type: 'string' as const }, email: { type: 'string' as const }, remark: { type: 'string' as const, description: 'Go omitempty: empty remark is omitted' },
  // 时间/邀请字段按Go名称输出；DeletedAt是来源大小写字段，软删仍可在列表展示。
  created_at: { type: 'integer' as const }, last_login_at: { type: 'integer' as const }, DeletedAt: { type: 'string' as const, format: 'date-time', nullable: true }, aff_code: { type: 'string' as const }, inviter_id: { type: 'integer' as const }, aff_count: { type: 'integer' as const }, aff_quota: { type: 'integer' as const }, aff_history_quota: { type: 'integer' as const },
  // 绑定与设置只是来源只读metadata；setting仍过滤通知秘密，绝不透传密码或凭证。
  github_id: { type: 'string' as const }, discord_id: { type: 'string' as const }, oidc_id: { type: 'string' as const }, wechat_id: { type: 'string' as const }, telegram_id: { type: 'string' as const }, linux_do_id: { type: 'string' as const }, stripe_customer: { type: 'string' as const }, setting: { type: 'string' as const },
  // Go列表的兼容零值，不提供任何口令/验证码内容。
  password: { type: 'string' as const, maxLength: 0, readOnly: true }, original_password: { type: 'string' as const, maxLength: 0, readOnly: true }, verification_code: { type: 'string' as const, maxLength: 0, readOnly: true },
  admin_permissions: { type: 'object' as const, readOnly: true, additionalProperties: { type: 'object' as const, additionalProperties: { type: 'boolean' as const } }, description: 'Detail-only effective permission view; Root writes partial matrices with a bound update proof' },
};
/** userResponse 描述已实现的单用户成功信封。 */
const userResponse = { type: 'object' as const, properties: { success: { type: 'boolean' as const }, message: { type: 'string' as const }, data: { type: 'object' as const, properties: userFields } } };
/** manageResponse按Go零User输出，只有role/status是真实目标值；不声明管理详情的remark/matrix。 */
const manageResponse={...userResponse,properties:{...userResponse.properties,data:{type:'object' as const,additionalProperties:false,required:Object.keys(userFields).filter(key=>key!=='remark'&&key!=='admin_permissions'),properties:Object.fromEntries(Object.entries(userFields).filter(([key])=>key!=='remark'&&key!=='admin_permissions')),description:'Go zero-value User projection: only role and status describe the target; other fields are zero or empty.'}}};
/** pageResponse 描述列表与搜索共同使用的真实分页信封。 */
const pageResponse = { ...userResponse, properties: { ...userResponse.properties, data: { type: 'object' as const, properties: { items: { type: 'array' as const, items: { type: 'object' as const, properties: userFields } }, total: { type: 'integer' as const }, page: { type: 'integer' as const }, page_size: { type: 'integer' as const } } } } };
/** 写入成功只有Go success/message，不返回扩展data。 */
const writeResponse = { type: 'object' as const, required: ['success', 'message'], properties: { success: { type: 'boolean' as const }, message: { type: 'string' as const }, message_key: { type: 'string' as const, description: 'Go ApiErrorT translation key on business failure only' } } };
/** Go资料输入；财务/绑定字段不成为写指令。 */
const userForm = { type: 'object' as const, properties: { id: { type: 'integer' as const }, username: { type: 'string' as const, minLength: 1, maxLength: 20 }, display_name: { type: 'string' as const, maxLength: 20 }, password: { type: 'string' as const, format: 'password', minLength: 8, maxLength: 128 }, role: { type: 'integer' as const, enum: [0, 1, 10, 100], description: '0/omitted creates role1; Root creates role10 with admin.user.create role proof; equal/higher creation denied' }, group: { type: 'string' as const, maxLength: 64, description: 'Ignored on create; omitted/empty clears group on update' }, email: { type: 'string' as const, maxLength: 50, description: 'Ignored by Go admin create/profile writes' }, remark: { type: 'string' as const, maxLength: 255 }, admin_permissions: { type: 'object' as const, nullable: true, additionalProperties: { type: 'object' as const, nullable: true, additionalProperties: { type: 'boolean' as const, nullable: true } }, description: 'Root partial resource overrides; null/omitted differs from {}; non-null update requires admin.user.update proof' } } };

/** Admin 普通用户管理入口；静态 search/group/catalog 在动态用户 ID 路由前注册。 */
@ApiTags('Users')
@ApiBearerAuth('session')
@Controller('api')
export class UsersController {
  /**
   * 注入实际用户管理服务。
   * @param users Admin普通用户管理服务。
   * @param auth 本人资料/口令轮换原宿主，本片不修改其凭证策略。
   */
  constructor(private readonly users: UsersService, private readonly auth: AuthService) {}

  /** @param action 实际用户操作。 @returns Go业务拒绝HTTP200，凭证/SQL异常继续由全局过滤。 */
  private async sourceResult<T>(action: () => Promise<T>) {
    try { return await action(); }
    catch (error) { if (error instanceof UserAdministrationError||error instanceof AccountLifecycleBusinessError) return { success: false, message: error.message, ...(error.messageKey ? { message_key: error.messageKey } : {}) }; throw error; }
  }

  /**
   * 修改当前用户偏好或资料；非空密码进入原口令校验和单次 proof 的轮换流程。
   * @param req 本人管理会话。
   * @param body 偏好白名单对象，不接受 id/role/quota 等字段。
   * @returns 保存后的当前用户白名单资料。
   */
  @Put('user/self')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Update own profile/preferences or set first password with account.password.set or rotate with account.password.change proof' })
  @ApiBody({ schema: { type: 'object', additionalProperties: false, properties: { language: { type: 'string', enum: ['zh', 'zh-CN', 'zh-TW', 'zhCN', 'zhTW', 'en', 'fr', 'ru', 'ja', 'vi'] }, sidebar_modules: { type: 'string', maxLength: 32768 }, username: { type: 'string', maxLength: 20 }, display_name: { type: 'string', maxLength: 128 }, password: { type: 'string', minLength: 8, maxLength: 128, format: 'password' }, original_password: { type: 'string', maxLength: 128, format: 'password' } } } })
  @ApiResponse({ status: 200, schema: userResponse })
  async updateSelf(@Req() req: Request, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    await this.auth.requireUser(req);
    await this.auth.limitCritical(req);
    if (body && typeof body === 'object' && !Array.isArray(body) && 'password' in body && body.password !== '') return { success: true, message: '', data: await this.auth.changeOwnPassword(req, res, body as Record<string, unknown>) };
    return { success: true, message: 'Update successful', data: await this.users.updateSelf(req, body) };
  }

  /**
   * 分页查询用户。
   * @param req 有效Admin/Root请求。
   * @param query HTTP分页与排序参数，未知排序安全回退。
   * @returns items/total/page/page_size 信封。
   */
  @Get('user')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Admin lists all roles and soft deleted users with bounded pagination' })
  @ApiQuery({ name: 'p', required: false, type: Number, description: 'One-based page, default 1' })
  @ApiQuery({ name: 'page_size', required: false, type: Number, description: 'Page size, maximum 100, default 10' })
  @ApiQuery({ name: 'sort_by', required: false, enum: ['id', 'username', 'quota', 'group', 'created_at', 'last_login_at'] })
  @ApiQuery({ name: 'sort_order', required: false, enum: ['asc', 'desc'] })
  @ApiResponse({ status: 200, schema: pageResponse })
  async list(@Req() req: Request, @Query() query: Record<string, string>) { return this.sourceResult(async () => ({ success: true, message: '', data: await this.users.list(req, query) })); }

  /**
   * 搜索用户，沿用列表分页契约。
   * @param req 有效Admin/Root请求。
   * @param query keyword/group/role/status和分页条件，非法数字语法忽略。
   * @returns 筛选后的用户分页信封。
   */
  @Get('user/search')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Admin searches all roles; invalid numeric filter syntax is ignored' })
  @ApiQuery({ name: 'p', required: false, type: Number, description: 'One-based page, default 1' })
  @ApiQuery({ name: 'page_size', required: false, type: Number, description: 'Page size, maximum 100, default 10' })
  @ApiQuery({ name: 'sort_by', required: false, enum: ['id', 'username', 'quota', 'group', 'created_at', 'last_login_at'] })
  @ApiQuery({ name: 'sort_order', required: false, enum: ['asc', 'desc'] })
  @ApiQuery({ name: 'keyword', required: false, type: String })
  @ApiQuery({ name: 'group', required: false, type: String })
  @ApiQuery({ name: 'role', required: false, type: Number })
  @ApiQuery({ name: 'status', required: false, type: Number })
  @ApiResponse({ status: 200, schema: pageResponse })
  async search(@Req() req: Request, @Query() query: Record<string, string>) { return this.sourceResult(async () => ({ success: true, message: '', data: await this.users.list(req, query, true) })); }

  /**
   * 创建普通账户或Root委派Admin10。
   * @param req 有效Admin/Root请求。
   * @param body 实际用户名和新口令；角色0归一1，额外财务/绑定字段忽略。
   * @returns Go成功信封，无data。
   */
  @Post('user')
  @HttpCode(200)
  @ApiOperation({ summary: 'Admin creates ordinary role1 with atomic credit; Root creates Admin10 with role-bound proof and Go preferences' })
  @ApiHeader({ name: 'X-Security-Proof', required: false, description: 'Optional for ordinary role0/1 creation; role10 creation requires a single-use admin.user.create proof with context {"role":10}.', schema: { type: 'string' } })
  @ApiBody({ schema: { ...userForm, required: ['username', 'password'] } })
  @ApiResponse({ status: 200, schema: writeResponse })
  async create(@Req() req: Request, @Body() body: unknown) { return this.sourceResult(async () => { await this.users.create(req, body); return { success: true, message: '' }; }); }

  /**
   * 更新资料，非空新口令还需绑定 proof。
   * @param req Admin普通资料；密码/显式矩阵均携带精确更新X-Security-Proof；矩阵只允许Root。
   * @param body 必须包含ID和用户名，group/display_name/remark省略按Go清空。
   * @returns Go成功信封，无data。
   */
  @Put('user')
  @HttpCode(200)
  @ApiOperation({ summary: 'Admin updates lower-user profile/password; password or explicit matrix consumes target-bound proof; only Root writes matrices' })
  @ApiHeader({ name: 'X-Security-Proof', required: false, description: 'Non-empty password or explicit non-null admin_permissions requires admin.user.update proof bound to {user_id: target id}; otherwise optional.', schema: { type: 'string' } })
  @ApiBody({ schema: { ...userForm, required: ['id', 'username'] } })
  @ApiResponse({ status: 200, schema: writeResponse })
  async update(@Req() req: Request, @Body() body: unknown) { return this.sourceResult(async () => { await this.users.update(req, body); return { success: true, message: '' }; }); }

  /**
   * 调整额度或按Go启停/晋升/降级用户。
   * @param req Admin真实请求，四动作必须携带匹配的单次proof，层级与Root保护先于proof。
   * @param body 目标、动作及额度参数。
   * @returns 四动作的Go零User信封；quota成功无data，不输出目标资料或钱包。
   */
  @Post('user/manage')
  @HttpCode(200)
  @ApiOperation({ summary: 'Admin adjusts quota without proof; user state and role actions require exact manage proof and target hierarchy' })
  @ApiHeader({ name: 'X-Security-Proof', required: false, description: 'enable/disable/promote/demote require admin.user.manage proof bound to {user_id: target id, action: exact action}; delete requires admin.user.delete bound to {user_id: target id}; add_quota does not require a proof.', schema: { type: 'string' } })
  @ApiBody({ schema: { type: 'object', required: ['id', 'action'], properties: { id: { type: 'integer', minimum: 1 }, action: { type: 'string', enum: ['add_quota', 'enable', 'disable', 'promote', 'demote', 'delete'] }, mode: { type: 'string', enum: ['add', 'subtract', 'override'] }, value: { type: 'integer', minimum: -Number.MAX_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER } } } })
  @ApiResponse({ status: 200, schema: {oneOf:[manageResponse,{type:'object',required:['success','message'],properties:{success:{type:'boolean'},message:{type:'string'}},description:'Go quota branch: business failure is HTTP200 success=false; successful quota change or soft delete has no data.'}]}})
  async manage(@Req() req: Request, @Body() body: unknown, @Res({passthrough:true}) response:Response) {
    // requestId复用本请求WeakMap冻结的服务端trace，响应/Billing/GoAudit一致；客户端同名header不可信。
    const requestId=auditRequestFacts(req,'/api/user/manage').requestId;response.setHeader('X-Oneapi-Request-Id',requestId);
    try{const data=await this.users.manage(req,body,requestId);return{success:true,message:'',...(data===undefined?{}:{data})};}
    catch(error){if(error instanceof ManualQuotaError)return{success:false,message:error.message};if(error instanceof UserAdministrationError||error instanceof AccountLifecycleBusinessError)return{success:false,message:error.message,...(error.messageKey?{message_key:error.messageKey}:{})};throw error;}
  }

  /**
   * 查询Users表格/表单需要的真实组名。
   * @param req 有效Admin/Root请求；PAT需要group:read。
   * @returns 当前GroupRatio配置的组名数组。
   */
  @Get('group')
  @ApiOperation({ summary: 'Admin reads configured GroupRatio names for user table/forms' })
  @ApiResponse({ status: 200, schema: { type: 'object', properties: { success: { type: 'boolean' }, message: { type: 'string' }, data: { type: 'array', items: { type: 'string' } } } } })
  async groups(@Req() req: Request) { return { success: true, message: '', data: await this.users.groups(req) }; }

  /**
   * 返回Go固定角色与委派权限目录。
   * @param req 有效Admin/Root请求，PAT另需user:read。
   * @returns 七个来源动作与Root/Admin角色目录信封。
   */
  @Get('authz/catalog')
  @ApiOperation({ summary: 'Admin reads source permission catalog and built-in root/admin grants' })
  @ApiResponse({ status: 200, schema: { type: 'object', properties: { success: { type: 'boolean' }, data: { type: 'object', properties: { resources: { type: 'array', items: { type: 'object' } }, roles: { type: 'array', items: { type: 'object', properties: { key: { type: 'string' }, name: { type: 'string' }, built_in: { type: 'boolean' }, superuser: { type: 'boolean' }, grants: { type: 'object', additionalProperties: true } } } } } } } } })
  async catalog(@Req() req: Request) { return { success: true, message: '', data: await this.users.catalog(req) }; }

  /**
   * 按主键读取用户。
   * @param req 有效Admin/Root请求，目标层级另检查。
   * @param userId HTTP路径中的用户主键文本。
   * @returns 白名单用户资料信封。
   */
  @Get('user/:id')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Admin reads lower roles; Root may read self/peer; business denial is HTTP200' })
  @ApiParam({ name: 'id', schema: { type: 'integer', minimum: 1 } })
  @ApiResponse({ status: 200, schema: userResponse })
  async get(@Req() req: Request, @Param('id') userId: string) { return this.sourceResult(async () => {
    return { success: true, message: '', data: await this.users.get(req, userId) };
  }); }

  /**
   * Admin以严格低级目标和delete proof清除live身份/凭证；财务父行私有留存。
   * @param req 已认证Admin及精确admin.user.delete proof。
   * @param userId 外部路径ID，正安全整数，soft/purged目标按Scoped查无记录。
   * @returns Go成功无data；域业务错误200 false，认证/真实存储错误保留。
   */
  @Delete('user/:id')
  @ApiOperation({ summary: 'Admin purges lower user live credentials; financial references are retained privately' })
  @ApiParam({name:'id',type:Number,description:'Positive target ID; a soft-deleted or purged user is not a valid target'})
  @ApiHeader({name:'X-Security-Proof',required:false,description:'A valid scoped lower target requires admin.user.delete proof bound to {user_id: target id}; hierarchy and missing-target errors precede proof.',schema:{type:'string'}})
  @ApiResponse({status:200,schema:writeResponse})
  async remove(@Req() req:Request,@Param('id') userId:string){return this.sourceResult(async()=>{await this.users.remove(req,userId);return{success:true,message:''};});}
}
