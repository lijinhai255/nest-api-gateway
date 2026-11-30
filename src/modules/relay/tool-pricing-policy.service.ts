import { Injectable, NotImplementedException, ServiceUnavailableException } from '@nestjs/common';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import { SecretsService } from '../../common/secrets.service.js';
import { readGoOptions } from '../../infrastructure/settings/go-options.js';

/** Go seedHardcodedToolPrices的名称部分，加上reservedBillableToolNames；同名客户端函数明确不按这些宿主工具费收费。 */
const excludedFunctionNames = new Set([
  'web_search', 'web_search_preview', 'file_search', 'google_search', 'image_generation',
  'google_search_grounded_prompt', 'search_std', 'search_pro', 'search_pro_sogou', 'search_pro_quark',
  'search_strategy_turbo', 'search_strategy_max', 'search_strategy_agent', 'search_strategy_agent_max',
  'bing_web_search', 'x_search_posts', 'x_search_profiles', 'deepseek_search', 'deepseek_fetch',
  'web_fetch', 'code_execution', 'tool_search',
]);

/**
 * 未迁移Go自定义函数按次收费时保守拒绝，避免只收token费用。
 * @param options 独立Nest库中已解密的Go选项，只读取工具价格键，绝不返回/持久化它。
 * @returns 无正价custom override时通过；不按客户端声明筛选，以覆盖未声明的返回函数名。
 * @throws NotImplementedException 正价custom override返回501；坏形状/无效价返回503，不泄露配置内容。
 */
export function assertToolPricesSupported(options: Record<string, string>): void {
  // raw仅代表运维工具价格JSON；缺省遵循Go空operator override，内建seed不意味着用户function被收费。
  const raw = options['tool_price_setting.prices'];
  if (raw === undefined) return;
  let prices: unknown;
  try { prices = JSON.parse(raw); } catch { throw new ServiceUnavailableException('Tool price configuration is not ready'); }
  if (!prices || typeof prices !== 'object' || Array.isArray(prices) || Object.keys(prices).length > 10000) throw new ServiceUnavailableException('Tool price configuration is not ready');
  for (const [key, price] of Object.entries(prices)) {
    // Go在第一个冒号分割tool_name:model_prefix*；全局保守判断不依赖当前模型或prefix优先级。
    const toolName = key.split(':', 1)[0]!;
    if (!toolName || typeof price !== 'number' || !Number.isFinite(price) || price < 0) throw new ServiceUnavailableException('Tool price configuration is not ready');
    if (price > 0 && !excludedFunctionNames.has(toolName)) throw new NotImplementedException('Custom function tool billing is not supported');
  }
}

/** 真实工具收费能力准入；读取加密选项，不修改额度或把配置交给插件。 */
@Injectable()
export class ToolPricingPolicyService {
  /** @param database 独立Nest库唯一连接池。 @param secrets 已持有部署加密密钥的服务器服务。 */
  constructor(private readonly database: DatabaseService, private readonly secrets: SecretsService) {}

  /**
   * 在报价/预留之前固定此请求的工具收费支持边界，不持DB锁跨网络。
   * @param channelType 固定厂商类型；仅OpenAI获得本片工具协议，其他厂商旧文字不受此限制。
   * @returns 当前完整配置支持时完成；坏密文/读取失败也不能默认为免费配置。
   */
  async assertSupported(channelType?: number): Promise<void> {
    if (channelType !== undefined && channelType !== 1) return;
    let options: Record<string, string>;
    try { options = await readGoOptions(this.database, this.secrets); }
    catch { throw new ServiceUnavailableException('Tool price configuration is not ready'); }
    assertToolPricesSupported(options);
  }
}
