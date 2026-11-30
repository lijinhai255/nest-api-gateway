import { Controller, ForbiddenException, Get, Header, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { SettingsService } from '../settings/settings.service.js';
import { AuthService } from '../auth/auth.service.js';
import { PerformanceService } from './performance.service.js';
import { SystemInfoService } from './system-info.service.js';
import { summaryResponseSchema, detailResponseSchema, syncResponseSchema, instancesResponseSchema } from './observability.schemas.js';

/** 模型性能沿用Go pricing导航策略，匿名只查看公共可用组。 */
@ApiTags('Performance and system information')
@ApiBearerAuth('session')
@Controller('api')
export class ObservabilityController {
  /**
   * 注入当前身份、真实指标和本机信息。
   * @param auth 管理会话认证服务。
   * @param performance 独立Nest数据库的样本统计。
   * @param system 本机运行快照，不伪造多节点注册。
   * @param settings 当前库原Go价格导航策略。
   */
  constructor(private readonly auth: AuthService, private readonly performance: PerformanceService, private readonly system: SystemInfoService, private readonly settings: SettingsService) {}

  /**
   * 读取当前可用组的模型性能摘要，权限遵循本站 pricing 登录要求。
   * @param req 当前会话。
   * @param hours Go兼容小时参数。
   * @param recent 重复 recent_model 参数，最多50个。
   * @returns Go SummaryAllResult 成功信封。
   */
  @Get('perf-metrics/summary')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Model performance summary for the currently usable groups' })
  @ApiQuery({ name: 'hours', required: false, type: Number })
  @ApiQuery({ name: 'recent_model', required: false, type: String, isArray: true })
  @ApiResponse({ status: 200, schema: summaryResponseSchema })
  async summary(@Req() req: Request, @Query('hours') hours?: string, @Query('recent_model') recent?: string | string[]) {
    const context = await this.settings.headerContext(req, 'perf');
    return { success: true, data: await this.performance.all(hours, typeof recent === 'string' ? [recent] : recent ?? [], await this.performance.allowedGroups(context?.user.group ?? '')) };
  }

  /**
   * 管理员全站性能摘要，对应 Go AdminAuth 而非 root-only。
   * @param req 当前会话，role至少10。
   * @param hours Go兼容小时参数。
   * @param recent 可选最近模型列表。
   * @returns Go SummaryAllResult 成功信封。
   */
  @Get('data/perf-metrics/summary')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Administrator dashboard site-wide performance summary' })
  @ApiQuery({ name: 'hours', required: false, type: Number })
  @ApiQuery({ name: 'recent_model', required: false, type: String, isArray: true })
  @ApiResponse({ status: 200, schema: summaryResponseSchema })
  async dashboard(@Req() req: Request, @Query('hours') hours?: string, @Query('recent_model') recent?: string | string[]) {
    // 全站仪表盘先当前Admin10角色门，后PAT log:read；公开性能分支不经过这里。
    const context = await this.auth.requireUser(req, 10);
    if (context.user.role < 10) throw new ForbiddenException('Administrator permission required');
    return { success: true, data: await this.performance.all(hours, typeof recent === 'string' ? [recent] : recent ?? [], await this.performance.allowedGroups(context.user.group, true)) };
  }

  /**
   * 模型/组详细小时曲线，与Go无样本语义及series_schema一致。
   * @param req 当前会话。
   * @param model 原始模型名，必填。
   * @param hours 统计小时数。
   * @param group 可选组，未授权组得到无样本结果。
   * @returns Go QueryResult 信封。
   */
  @Get('perf-metrics')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Hourly performance detail for one model' })
  @ApiQuery({ name: 'model', required: true, type: String })
  @ApiQuery({ name: 'hours', required: false, type: Number })
  @ApiQuery({ name: 'group', required: false, type: String })
  @ApiResponse({ status: 200, schema: detailResponseSchema })
  async detail(@Req() req: Request, @Query('model') model = '', @Query('hours') hours?: string, @Query('group') group?: string) {
    const context = await this.settings.headerContext(req, 'perf');
    return { success: true, data: await this.performance.detail(model, hours, group, await this.performance.allowedGroups(context?.user.group ?? '')) };
  }

  /**
   * 返回当前真实单节点同步主题。
   * @param req root会话，不允许普通用户读主机状态。
   * @returns Go NodeSyncStatus 信封。
   */
  @Get('system-info/sync')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Read actual local-node sync state; no distributed topics are configured' })
  @ApiResponse({ status: 200, schema: syncResponseSchema })
  async sync(@Req() req: Request) { await this.auth.requireRoot(req); return { success: true, message: '', data: this.system.sync() }; }

  /**
   * 返回单实例实际资源快照与版本，不暴露环境/连接/密钥。
   * @param req root会话。
   * @returns Go SystemInstanceResponse数组信封。
   */
  @Get('system-info/instances')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Read the real local API instance, OS resources, process start and deployment revision' })
  @ApiResponse({ status: 200, schema: instancesResponseSchema })
  async instances(@Req() req: Request) { await this.auth.requireRoot(req); return { success: true, message: '', data: await this.system.instances() }; }
}
