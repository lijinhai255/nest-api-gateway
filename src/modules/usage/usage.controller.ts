import { BadRequestException, Controller, ForbiddenException, Get, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { AuthService } from '../auth/auth.service.js';
import { UsageService } from './usage.service.js';

/** 管理端日志与仪表盘适配器；自身接口不能通过 query 越权选择其他用户。 */
@Controller('api')
@ApiTags('Usage and dashboard')
@ApiBearerAuth('session')
export class UsageController {
  /**
   * 注入数据库统计与会话权限服务。
   * @param usage 持久化用量查询。
   * @param auth 当前请求授权。
   */
  constructor(private readonly usage: UsageService, private readonly auth: AuthService) {}

  /**
   * 判断已注册的自身路径与 root 路径，不使用客户端 query 决定身份范围。
   * @param req HTTP 请求，path 只匹配 /self 独立路径段。
   * @returns 自身用户 ID 或 root 全站查询的 undefined。
   */
  private async owner(req: Request): Promise<number | undefined> {
    if (req.path.split('/').includes('self')) return (await this.auth.requireUser(req)).user.id;
    const context = await this.auth.requireUser(req);
    if (context.user.role < 10) throw new ForbiddenException('Administrator permission required');
    return undefined;
  }

  /**
   * 读取分页用量日志；未知费用在 content 中明确标识。
   * @param req 自身或 root 请求。
   * @param query 分页及模型/用户/token/时间筛选。
   * @returns 管理端分页信封。
   */
  @Get(['log', 'log/self'])
  @ApiOperation({ summary: '分页读取用量日志；/self强制当前用户' })
  @ApiQuery({ name: 'p', required: false, type: Number })
  @ApiQuery({ name: 'page_size', required: false, type: Number })
  @ApiQuery({ name: 'model_name', required: false })
  @ApiQuery({ name: 'start_timestamp', required: false, type: Number })
  @ApiQuery({ name: 'end_timestamp', required: false, type: Number })
  async logs(@Req() req: Request, @Query() query: Record<string, string>) {
    // context/owner固定真实身份；普通用户本人日志受Go时间窗口限制。
    const context = await this.auth.requireUser(req); const owner = await this.owner(req);
    const bounded = owner !== undefined && context.user.role < 10 ? await this.usage.bounded(query) : query;
    return { success: true, data: await this.usage.logs(bounded, owner, context.user.role) };
  }

  /**
   * 读取费用汇总及最近一分钟吞吐。
   * @param req 自身或 root 请求。
   * @param query 同日志筛选参数。
   * @returns quota/rpm/tpm 管理端信封。
   */
  @Get(['log/stat', 'log/self/stat'])
  @ApiOperation({ summary: '汇总费用及最近一分钟请求/token' })
  async stats(@Req() req: Request, @Query() query: Record<string, string>) {
    // context/owner保留本人范围，普通用户的费用日期沿用Go查询上限。
    const context = await this.auth.requireUser(req); const owner = await this.owner(req);
    const bounded = owner !== undefined && context.user.role < 10 ? await this.usage.bounded(query) : query;
    return { success: true, message: '', data: await this.usage.stats(bounded, owner) };
  }

  /**
   * 返回仪表盘时序、用户或调用流向聚合。
   * @param req 已注册自身/root路径；flow路径决定维度。
   * @param query 时间窗口和筛选。
   * @returns 成功结算记录的实际聚合数组。
   */
  @Get(['data', 'data/self', 'data/flow', 'data/flow/self', 'data/users'])
  @ApiOperation({ summary: '读取仪表盘聚合；/self仅当前用户' })
  async data(@Req() req: Request, @Query() query: Record<string, string>) {
    // context/owner决定SQL投影，路径决定flow/users维度，客户端参数不能提高可见级别。
    const context = await this.auth.requireUser(req); const owner = await this.owner(req);
    const flow = req.path.includes('/flow');
    if (flow && (!Number.isSafeInteger(Number(query.start_timestamp)) || Number(query.start_timestamp) <= 0 || !Number.isSafeInteger(Number(query.end_timestamp)) || Number(query.end_timestamp) < Number(query.start_timestamp))) throw new BadRequestException('Invalid flow time range');
    const bounded = owner !== undefined ? await this.usage.bounded(query) : query;
    return { success: true, message: '', data: await this.usage.data(bounded, owner, flow, req.path.endsWith('/users'), context.user.role) };
  }

  /**
   * 让 root 查看异常/崩溃遗留预留，避免未知费用被无声忽略。
   * @param req root 请求。
   * @returns 待人工按上游账单核对的记录。
   */
  @Get('gateway/ledger/pending')
  @ApiOperation({ summary: '查看待对账预留（root）', description: '缺失usage、断流或进程崩溃后不会自动退款。保留预留，可按request_id与上游核对。' })
  async pending(@Req() req: Request) { await this.auth.requireRoot(req); return { success: true, data: await this.usage.pending() }; }
}
