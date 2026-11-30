import { Body, Controller, Get, Param, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { AuthService } from '../auth/auth.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { ModelsService } from './models.service.js';
import { object } from '../../common/input.js';

/** New API 模型选择、价格展示及管理员明确配置价格的接口。 */
@Controller('api')
@ApiTags('Models and pricing')
@ApiBearerAuth('session')
export class ModelsController {
  /**
   * 注入目录与管理会话服务。
   * @param models 模型与收费规则服务。
   * @param auth 管理端身份认证服务。
   * @param settings 当前库导航访问策略。
   */
  constructor(private readonly models: ModelsService, private readonly auth: AuthService, private readonly settings: SettingsService) {}

  /**
   * 为 Playground 返回当前用户组可选模型。
   * @param req 管理端 Bearer 请求。
   * @param group 用户选择的分组，省略时使用 default。
   * @returns 管理端信封中的模型名称数组。
   */
  @Get('user/models')
  @ApiOperation({ summary: '获取可调用的模型列表' })
  async list(@Req() req: Request, @Query('group') group?: string) {
    const context = await this.auth.requireUser(req);
    return { success: true, data: await this.models.listForUser(context.user.group, group) };
  }

  /**
   * 返回当前实际支持的用户组及倍率。
   * @param req 已登录请求。
   * @returns 原Go配置决定的可用组、描述与用户专属倍率。
   */
  @Get('user/self/groups')
  @ApiOperation({ summary: '获取用户可用分组' })
  async groups(@Req() req: Request) { const context = await this.auth.requireUser(req); return { success: true, data: await this.models.groups(context.user.group) }; }

  /** 读取Go公开可用组目录，不暴露任何账户专属组或配置秘密。 */
  @Get('user/groups')
  @ApiOperation({ summary: '读取公开可用分组' })
  async publicGroups() { return { success: true, message: '', data: await this.models.groups('') }; }

  /**
   * 返回 New API 价格页期望的顶层扩展字段。
   * @param req 已登录请求。
   * @returns 与真实结算共用的Go价格及可见组，不含渠道秘密。
   */
  @Get('pricing')
  @ApiOperation({ summary: '读取Go兼容价格目录', description: '500000额度单位=1USD；使用与结算相同的倍率/按次/表达式配置及组可见性。' })
  async pricing(@Req() req: Request) {
    const context = await this.settings.headerContext(req, 'square');
    return this.models.publicPricing(context?.user.group ?? '');
  }

  /**
   * 管理员通过文档配置模型计费，避免把测试费率当作厂商成本。
   * @param req root 管理会话。
   * @param model URL 编码的模型名称。
   * @param body input_rate/output_rate，单位为额度单位/token。
   * @returns 已持久化费率的成功信封。
   */
  @Put('gateway/prices/:model')
  @ApiOperation({ summary: '配置模型网关收费规则（root）' })
  @ApiBody({ schema: { type: 'object', required: ['input_rate', 'output_rate'], properties: { input_rate: { type: 'integer', minimum: 1, maximum: 1000000, description: '输入每token额度单位' }, output_rate: { type: 'integer', minimum: 1, maximum: 1000000, description: '输出每token额度单位' } } } })
  async price(@Req() req: Request, @Param('model') model: string, @Body() body: unknown) {
    await this.auth.requireRoot(req);
    // input 仅允许从验证后的对象读取数值，定价服务检查模型及边界。
    const input = object(body);
    return { success: true, data: await this.models.setPrice(model, input.input_rate, input.output_rate) };
  }

}
