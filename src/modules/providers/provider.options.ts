import { BadRequestException, NotImplementedException } from '@nestjs/common';
import type { ProviderChannel } from './provider.service.js';

/** 允许按渠道改变的生成参数；模型/消息/预算上限不得被任意覆盖操作改写。 */
const overridableFields = new Set(['temperature', 'top_p', 'top_k', 'frequency_penalty', 'presence_penalty', 'seed', 'stop', 'thinking', 'reasoning_effort', 'response_format', 'web_search', 'search_model', 'enable_search']);
/** Go命名套餐对应的真实OpenAI协议前缀；不接受任意字符串当作网络URL。 */
const codingBases: Record<string, string> = { 'glm-coding-plan': 'https://open.bigmodel.cn/api/coding/paas/v4', 'glm-coding-plan-international': 'https://api.z.ai/api/coding/paas/v4', 'kimi-coding-plan': 'https://api.kimi.com/coding/v1', 'doubao-coding-plan': 'https://ark.cn-beijing.volces.com/api/coding/v3' };
/** Go四种厂商的默认host，用于历史记录中空base_url的实际出站解析。 */
const defaultBases: Record<number, string> = { 1: 'https://api.openai.com', 24: 'https://generativelanguage.googleapis.com', 26: 'https://open.bigmodel.cn', 45: 'https://ark.cn-beijing.volces.com' };

/**
 * 检查参数覆盖的明确子集，包含Go实际导入的thinking和operations.delete。
 * @param override 管理员保存的参数覆盖JSON对象，省略时无覆盖。
 * @param type 可选厂商类型；省略时使用通用OpenAI字段检查。
 * @returns 校验成功后完成，不修改输入对象。
 * @throws NotImplementedException 不支持的操作或可能改变预算的字段返回501。
 * @throws BadRequestException 结构或路径非法时返回400。
 */
export function validateParameterOverrides(override?: Record<string, unknown>, type?: number): void {
  if (!override) return;
  for (const field of Object.keys(override)) if (field !== 'operations' && !overridableFields.has(field)) throw new NotImplementedException('Channel parameter override is not supported');
  if (type === 24) {
    // 原生Gemini只接收已转换字段；未实现的搜索/格式/思考预算不能被保存后静默忽略。
    const supported = new Set(['operations', 'thinking', 'temperature', 'top_p', 'top_k', 'frequency_penalty', 'presence_penalty', 'seed', 'stop']);
    for (const field of Object.keys(override)) if (!supported.has(field)) throw new NotImplementedException('This native Gemini override is not supported');
    if (override.thinking !== undefined && (!override.thinking || typeof override.thinking !== 'object' || Array.isArray(override.thinking) || (override.thinking as Record<string, unknown>).type !== 'disabled' || Object.keys(override.thinking).length !== 1)) throw new NotImplementedException('Only disabled Gemini thinking override is supported');
  }
  if (override.operations === undefined) return;
  if (!Array.isArray(override.operations) || override.operations.length > 100) throw new BadRequestException('Invalid channel parameter operations');
  for (const entry of override.operations) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new BadRequestException('Invalid channel parameter operation');
    // operation 是单条Go参数操作；此切片只支持已导入的顶层delete，不能改写额度预算。
    const operation = entry as Record<string, unknown>;
    if (operation.mode !== 'delete') throw new NotImplementedException('Only delete parameter operations are supported');
    if (typeof operation.path !== 'string' || !overridableFields.has(operation.path) || Object.keys(operation).some(key => key !== 'mode' && key !== 'path')) throw new BadRequestException('Invalid channel parameter operation path');
  }
}

/**
 * 复制请求并实际执行渠道映射、系统提示词及生成参数覆盖，不修改调用方数据。
 * @param channel 服务端渠道配置，所有凭证仍只用于请求头。
 * @param body 已由Relay校验的OpenAI请求体。
 * @returns 发送到协议适配器的独立请求对象。
 * @throws 输入配置不受支持时在发起网络请求之前明确拒绝。
 */
export function applyChannelOptions(channel: ProviderChannel, body: Record<string, unknown>): Record<string, unknown> {
  // payload 深复制消息和嵌套参数，避免系统提示词和参数操作污染原始计费输入。
  const payload = structuredClone(body);
  validateParameterOverrides(channel.param_override, channel.type);
  if (channel.param_override) {
    for (const [field, value] of Object.entries(channel.param_override)) if (field !== 'operations') payload[field] = structuredClone(value);
    for (const operation of channel.param_override.operations as { mode: string; path: string }[] | undefined ?? []) delete payload[operation.path];
  }
  if (typeof body.model === 'string' && channel.model_mapping && Object.hasOwn(channel.model_mapping, body.model)) payload.model = channel.model_mapping[body.model];
  // prompt 来自root配置；覆盖模式去掉原system/developer，追加模式保留原消息。
  const prompt = channel.setting?.system_prompt;
  if (typeof prompt === 'string' && prompt) {
    if (!Array.isArray(payload.messages)) throw new BadRequestException('Invalid channel messages');
    // messages 只选择文本消息；Relay负责内容/role的完整输入验证。
    const messages = payload.messages as Record<string, unknown>[];
    payload.messages = [{ role: 'system', content: prompt }, ...(channel.setting?.system_prompt_override === true ? messages.filter(message => message.role !== 'system' && message.role !== 'developer') : messages)];
  }
  return payload;
}

/**
 * 返回厂商API协议前缀，已配置完整前缀时不重复追加。
 * @param channel 服务端渠道类型和经过白名单校验的URL前缀。
 * @returns 后面可拼接固定协议路径的基础URL。
 */
export function protocolBaseUrl(channel: ProviderChannel): string {
  // base/type 区分Go保存的纯host和用户显式保存的API前缀。
  const type = channel.type ?? 1;
  const configured = channel.base_url || defaultBases[type];
  if (!configured) throw new NotImplementedException('This provider type is not supported');
  const base = (codingBases[configured] ?? configured).replace(/\/+$/u, '');
  if (type === 24) return /\/v1(?:beta|alpha)?$/u.test(base) ? base : `${base}/v1beta`;
  if (type === 26) return base.endsWith('/api/paas/v4') || base.endsWith('/api/coding/paas/v4') ? base : `${base}/api/paas/v4`;
  if (type === 45) return /\/api\/(?:coding\/)?v3$/u.test(base) ? base : `${base}/api/v3`;
  return new URL(base).pathname === '/' ? `${base}/v1` : base;
}
