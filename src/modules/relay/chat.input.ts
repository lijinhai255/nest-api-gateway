import { BadRequestException } from '@nestjs/common';
import { integer, object, string, unsupported } from '../../common/input.js';
import { chatExtensionFields, validateChatExtensions, validateChatMessages } from '../providers/adapters/openai/chat-protocol.js';

/**
 * 校验文字/函数工具聊天与结构化输出格式，建立输出上限及保守输入预算。
 * @param input 来自 /v1 或 Playground 的请求体。
 * @returns 出站请求体、公开模型、组及按 UTF-8 字节数计算的 token 预算。
 * @throws BadRequestException 输入格式/边界错误；不支持的计费模态返回 501。
 */
export function parseChat(input: unknown) {
  // body 为外部对象；allowed 是本次明确支持的 OpenAI 字段白名单。
  const body = object(input);
  const allowed = new Set(['model', 'messages', 'group', 'stream', 'max_tokens', 'max_completion_tokens', 'temperature', 'top_p', 'frequency_penalty', 'presence_penalty', 'seed', 'stop', 'stream_options', 'reasoning_effort', ...chatExtensionFields]);
  for (const field of Object.keys(body)) if (!allowed.has(field)) unsupported(`Chat field '${field}' is not supported in this preview`);
  // model/group 来自前端或SDK；组授权在身份解析后按Go策略验证，省略时继承所属组。
  const model = string(body, 'model');
  if (body.reasoning_effort !== undefined && (typeof body.reasoning_effort !== 'string' || !['none','minimal','low','medium','high','xhigh','max'].includes(body.reasoning_effort))) throw new BadRequestException('Invalid reasoning effort');
  const group = body.group === undefined ? undefined : string(body, 'group', undefined, 256);
  // messages 包含文本/工具历史，扩展声明与schema和消息共同纳入保守预算。
  const messages = validateChatMessages(body.messages);
  validateChatExtensions(body);
  // inputBudget 覆盖完整输入结构，不冒充精确 tokenizer；最终注入内容另在 wire 边界重算。
  const inputBudget = Buffer.byteLength(JSON.stringify(body), 'utf8') + messages.length * 32 + 64;
  if (inputBudget > 64 * 1024) throw new BadRequestException('Chat input exceeds 64 KiB budget');
  if (body.stream !== undefined && typeof body.stream !== 'boolean') throw new BadRequestException('stream must be boolean');
  if (body.max_tokens !== undefined && body.max_completion_tokens !== undefined) throw new BadRequestException('Choose one output token limit');
  // outputBudget 默认限制 1024 个输出 token，最多 8192，实际传给上游保证预算可执行。
  const outputBudget = integer(body.max_completion_tokens ?? body.max_tokens, 1024, 1, 8192);
  // outgoing 删除仅用于网关路由的 group，不把内部选择字段传给上游。
  const outgoing: Record<string, unknown> = { ...structuredClone(body), messages, stream: body.stream ?? false };
  // Go现代FunctionRequest把parameters:null转nil并省略；仅归一独立出站副本，legacy RawMessage/嵌套null及计费原文不变。
  if (Array.isArray(outgoing.tools)) for (const value of outgoing.tools) {
    // definition是已校验的现代函数声明，不触碰functions字段或schema内部内容。
    const definition = object(object(value).function);
    if (definition.parameters === null) {
      // normalized隔离内部JS共享引用，不能通过同一声明对象误删legacy RawMessage的null。
      const normalized = { ...definition };
      delete normalized.parameters;
      object(value).function = normalized;
    }
  }
  delete outgoing.group;
  if (body.max_completion_tokens !== undefined) outgoing.max_completion_tokens = outputBudget;
  else outgoing.max_tokens = outputBudget;
  for (const [field, minimum, maximum] of [['temperature', 0, 2], ['top_p', 0, 1], ['frequency_penalty', -2, 2], ['presence_penalty', -2, 2]] as const) {
    if (body[field] !== undefined && (typeof body[field] !== 'number' || !Number.isFinite(body[field]) || body[field] < minimum || body[field] > maximum)) throw new BadRequestException(`Invalid ${field}`);
  }
  if (body.seed !== undefined) integer(body.seed, 0, -2147483648, 2147483647);
  if (body.stop !== undefined && !(typeof body.stop === 'string' || Array.isArray(body.stop) && body.stop.length <= 4 && body.stop.every((value) => typeof value === 'string' && value.length <= 256))) throw new BadRequestException('Invalid stop');
  if (typeof body.stop === 'string' && body.stop.length > 256) throw new BadRequestException('Invalid stop');
  if (body.stream_options !== undefined) {
    // options 只支持 usage 开关；Provider 将强制 include_usage=true 供正确计费。
    const options = object(body.stream_options);
    if (Object.keys(options).some((key) => key !== 'include_usage') || (options.include_usage !== undefined && typeof options.include_usage !== 'boolean')) throw new BadRequestException('Invalid stream_options');
  }
  return { body: outgoing, model, group, inputBudget, outputBudget };
}
