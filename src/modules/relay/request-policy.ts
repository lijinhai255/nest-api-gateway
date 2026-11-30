import { BadRequestException, HttpException, NotImplementedException } from '@nestjs/common';
import { object, type Input } from '../../common/input.js';
import type { StageOutcome } from '../request-processing/request-plan.js';
import type { PreparedCompletion } from '../providers/provider.service.js';
import { parseChat } from './chat.input.js';
import { assertChatCapabilities, chatExtensionFields } from '../providers/adapters/openai/chat-protocol.js';

/** 明确的本地内容策略停止，不能归因厂商或触发自动禁用。 */
export class RequestPolicyError extends HttpException {
 /** policy在账务/性能路径中区分本地策略与供应商失败。 */ readonly policy = true;
 /** @param code Go安全错误分类。 @param message 已去敏的公开说明。 @param status 默认400拒绝，必需hook失败为503。 */
 constructor(readonly code: string, message: string, status = 400) { super({ code, message }, status); }
}
/** @param outcome 真实stage结果。 @returns 仅继续状态通过；所有拒绝/必须失败在出站前停止。 */
export function checkedStage(outcome: StageOutcome): StageOutcome { if (outcome.rejected) throw new RequestPolicyError('request_rejected', String(outcome.rejected.message || 'Request rejected by policy')); if (outcome.failed) throw new RequestPolicyError('request_plugin_failed', 'Request plugin could not complete', 503); return outcome; }
/** @param body 实际文本消息对象。 @returns 保留原校验器边界的白名单投影，不能让未知模态绕过。 */
function validateOpenAi(body: Input): void {
 const clientFields = ['model','messages','stream','max_tokens','max_completion_tokens','temperature','top_p','frequency_penalty','presence_penalty','seed','stop','stream_options','reasoning_effort',...chatExtensionFields];
 const allowed = new Set([...clientFields,'top_k','thinking','response_format','web_search','search_model','enable_search']);
 if (Object.keys(body).some((key) => !allowed.has(key))) throw new NotImplementedException('Transformed chat modality or field is unsupported');
 parseChat(Object.fromEntries(Object.entries(body).filter(([key]) => clientFields.includes(key))));
}
/** @param parts 原生Gemini文本parts。 @returns 确认只有可预算的文本，不接受inlineData/functionCall等隐式模态。 */
function textParts(parts: unknown): void { if (!Array.isArray(parts) || parts.length < 1 || parts.length > 200 || parts.some((part) => !part || typeof part !== 'object' || Array.isArray(part) || Object.keys(part).some((key) => key !== 'text') || typeof (part as Input).text !== 'string')) throw new NotImplementedException('Transformed native modality is unsupported'); }
/**
 * 最终wire体在reserve之前重新检查模态、固定路由和实际输出上限，返回保守输入预算。
 * @param prepared egress后的实际厂商JSON。
 * @param originalOutputBudget 首次客户校验通过的最大输出，不允许任何hook扩大。
 * @returns 实际出站JSON UTF8字节保守上界，包含系统提示和所有插件注入。
 */
export function validateWireRequest(prepared: PreparedCompletion, originalOutputBudget: number): { promptBudget: number; outputBudget: number } {
 const body = object(prepared.body); let output: unknown;
 assertChatCapabilities(prepared.channel.type, body);
 if (prepared.channel.type === 24) {
  if (Object.keys(body).some((key) => !['contents','systemInstruction','generationConfig'].includes(key))) throw new NotImplementedException('Transformed native field is unsupported');
  if (!Array.isArray(body.contents) || !body.contents.length || body.contents.length > 200) throw new BadRequestException('Invalid native text messages');
  for (const value of body.contents) { const content = object(value); if (!['user','model'].includes(String(content.role)) || Object.keys(content).some((key) => !['role','parts'].includes(key))) throw new NotImplementedException('Transformed native content is unsupported'); textParts(content.parts); }
  if (body.systemInstruction !== undefined) { const system = object(body.systemInstruction); if (Object.keys(system).some((key) => key !== 'parts')) throw new NotImplementedException('Transformed native system instruction is unsupported'); textParts(system.parts); }
  const config = object(body.generationConfig); const allowed = ['temperature','topP','topK','frequencyPenalty','presencePenalty','seed','maxOutputTokens','stopSequences','thinkingConfig']; if (Object.keys(config).some((key) => !allowed.includes(key))) throw new NotImplementedException('Transformed native generation option is unsupported'); output = config.maxOutputTokens;
 } else {
  validateOpenAi(body); if (body.model !== prepared.model || body.stream !== prepared.stream) throw new BadRequestException('Transformed request changed fixed routing'); output = body.max_completion_tokens ?? body.max_tokens;
 }
 if (!Number.isSafeInteger(output) || Number(output) < 1 || Number(output) > originalOutputBudget) throw new BadRequestException('Request plugins cannot remove or increase the output token limit');
 // serialized包含真实wire全部内容，不遗漏Gemini systemInstruction或未知新增诊断字段的字节开销。
 const serialized = JSON.stringify(body); const promptBudget = Buffer.byteLength(serialized,'utf8') + (Array.isArray(body.messages) ? body.messages.length : Array.isArray(body.contents) ? body.contents.length : 0) * 32 + 64;
 if (promptBudget > 64 * 1024) throw new BadRequestException('Transformed text input exceeds 64 KiB budget');
 return { promptBudget, outputBudget: Number(output) };
}
