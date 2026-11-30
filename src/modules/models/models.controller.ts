import { Body, Controller, Get, Param, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { AuthService } from '../auth/auth.service.js';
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
   */
  constructor(private readonly models: ModelsService, private readonly auth: AuthService) {}

  /**
   * 为 Playground 返回当前用户组可选模型。
   * @param req 管理端 Bearer 请求。
   * @param group 用户选择的分组，省略时使用 default。
   * @returns 管理端信封中的模型名称数组。
   */
  @Get('user/models')
  @ApiOperation({ summary: '获取可调用的模型列表' })
  async list(@Req() req: Request, @Query('group') group?: string) {
    await this.auth.requireUser(req);
    return { success: true, data: await this.models.list(group) };
  }

  /**
   * 返回当前实际支持的用户组及倍率。
   * @param req 已登录请求。
   * @returns default 组、倍率 1；不声明未实现的跨组路由。
   */
  @Get('user/self/groups')
  @ApiOperation({ summary: '获取用户可用分组' })
  async groups(@Req() req: Request) { await this.auth.requireUser(req); return { success: true, data: { default: { desc: '默认分组', ratio: 1 } } }; }

  /**
   * 返回 New API 价格页期望的顶层扩展字段。
   * @param req 已登录请求。
   * @returns 当前模型及配置费率；description 标注尚未设置的测试费率。
   */
  @Get('pricing')
  @ApiOperation({ summary: '读取网关费率', description: '500000额度单位=1USD。未配置模型采用1单位/token测试费率；此处不是厂商公开报价。' })
  async pricing(@Req() req: Request) {
    await this.auth.requireUser(req);
    // names 为已启用模型；data 逐项附加费率，保持后端计费与前端展示一致。
    const names = await this.models.list();
    const data = await Promise.all(names.map(async (name, index) => {
      // price 是当前配置，不是历史账单快照。
      const price = await this.models.price(name);
      return { id: index + 1, model_name: name, description: price.configured ? '网关自定义费率' : '测试费率：输入/输出1额度单位/token，请通过Swagger配置正式费率', quota_type: 0, model_ratio: price.inputRate, completion_ratio: price.outputRate / price.inputRate, model_price: 0, enable_groups: ['default'], supported_endpoint_types: ['openai'], tags: '', vendor_id: 0 };
    }));
    return { success: true, data, vendors: [], group_ratio: { default: 1 }, usable_group: { default: { desc: '默认分组', ratio: 1 } }, supported_endpoint: { openai: { path: '/v1/chat/completions', method: 'POST' } }, auto_groups: [] };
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

  /**
   * 读取管理员自定义模型预填组；当前没有组记录，返回真实空集合。
   * @param req root 请求。
   * @returns 空数组，不模拟上游模型数据。
   */
  @Get('prefill_group')
  @ApiOperation({ summary: '读取模型预填组' })
  async prefill(@Req() req: Request) { await this.auth.requireRoot(req); return { success: true, data: [] }; }
}
