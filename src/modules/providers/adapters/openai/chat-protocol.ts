import { BadRequestException, NotImplementedException } from '@nestjs/common';
import { object, type Input } from '../../../../common/input.js';

/** 本片允许的额外 Chat 字段，供入口与插件最终 wire 共用同一白名单。 */
export const chatExtensionFields = ['tools', 'tool_choice', 'parallel_tool_calls', 'functions', 'function_call', 'response_format'] as const;

/** @param value 客户端字段容器。 @param fields 该容器明确支持的字段。 @returns 未知协议字段明确拒绝，不回显客户值。 */
function only(value: Input, fields: string[]): void {
  if (Object.keys(value).some((field) => !fields.includes(field))) throw new NotImplementedException('This chat protocol field is not supported');
}

/** @param value 协议中的函数/命名 schema 名称。 @returns 校验名称格式；不改大小写。 */
function name(value: unknown): void {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/u.test(value)) throw new BadRequestException('Invalid chat function or schema name');
}

/**
 * 检查 schema 为有界 JSON 数据，不解析 $ref、不执行任何工具或代码。
 * @param value 客户端 parameters/schema 对象。
 * @returns 校验完成，原数值/布尔/null/属性顺序不变。
 */
function schema(value: unknown): void {
  object(value);
  // nodes 防止大量小节点，ancestors 防止内部插件传入循环对象；深度最多 32 层。
  let nodes = 0;
  const ancestors = new Set<object>();
  /** @param item 当前 JSON 节点。 @param depth 从 schema 根开始的深度。 @returns 仅验证数据。 */
  const visit = (item: unknown, depth: number): void => {
    if (++nodes > 10000 || depth > 32) throw new BadRequestException('Chat schema exceeds limits');
    if (typeof item === 'number') {
      // schema 在 Go 使用 RawMessage；Node已解析的不安全整数无法保证原值，明确拒绝而非透传舍入值。
      if (!Number.isFinite(item) || Number.isInteger(item) && !Number.isSafeInteger(item)) throw new BadRequestException('Chat schema number cannot be represented safely');
      return;
    }
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return;
    if (!item || typeof item !== 'object' || ancestors.has(item)) throw new BadRequestException('Invalid chat schema');
    ancestors.add(item);
    for (const child of Object.values(item)) visit(child, depth + 1);
    ancestors.delete(item);
  };
  visit(value, 0);
}

/** @param value 客户端函数声明。 @returns 校验受支持的 function schema，不执行函数。 */
function declaration(value: unknown): string {
  // fn 仅代表公开声明，绝不包含宿主可调用的函数引用。
  const fn = object(value);
  only(fn, ['name', 'description', 'parameters', 'strict']);
  name(fn.name);
  if (fn.description !== undefined && typeof fn.description !== 'string') throw new BadRequestException('Invalid function description');
  if (fn.strict !== undefined && fn.strict !== null && typeof fn.strict !== 'boolean') throw new BadRequestException('Invalid strict option');
  if (fn.parameters !== undefined && fn.parameters !== null) schema(fn.parameters);
  return fn.name as string;
}

/** @param value 已完成的重放函数调用。 @returns 校验调用名和原始字符串参数；参数可为上游截断的 JSON。 */
function call(value: unknown): void {
  // fn 为客户端重放历史，不解析 arguments，以免 length 截断变成假失败。
  const fn = object(value);
  only(fn, ['name', 'arguments']);
  name(fn.name);
  if (typeof fn.arguments !== 'string') throw new BadRequestException('Invalid function arguments');
}

/**
 * 验证文本及工具循环消息，返回独立副本供渠道/插件处理。
 * @param value 客户端 messages；最多 200 条，不接受多模态 parts。
 * @returns 保留 name/tool_call_id/content null 和调用历史的消息副本。
 */
export function validateChatMessages(value: unknown): Input[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 200) throw new BadRequestException('messages must contain 1..200 text or tool messages');
  return value.map((entry) => {
    // message 为单条外部消息；允许空 content 只表示 assistant 正在要求调用工具。
    const message = object(entry);
    only(message, ['role', 'content', 'name', 'tool_calls', 'tool_call_id', 'function_call', 'refusal']);
    if (typeof message.role !== 'string') throw new BadRequestException('Invalid chat role');
    if (!['system', 'developer', 'user', 'assistant', 'tool', 'function'].includes(message.role)) throw new NotImplementedException('This chat role is not supported');
    if (message.name !== undefined) name(message.name);
    if (message.refusal !== undefined && (message.role !== 'assistant' || message.refusal !== null && typeof message.refusal !== 'string')) throw new BadRequestException('Invalid assistant refusal');
    if (message.tool_calls !== undefined) {
      if (message.role !== 'assistant' || message.function_call !== undefined || !Array.isArray(message.tool_calls) || message.tool_calls.length < 1 || message.tool_calls.length > 128) throw new BadRequestException('Invalid assistant tool calls');
      // ids 避免单条历史中出现无法关联结果的重复调用 ID。
      const ids = new Set<string>();
      for (const entry of message.tool_calls) {
        const tool = object(entry);
        only(tool, ['id', 'type', 'function']);
        if (tool.type !== 'function') throw new NotImplementedException('Only function tools are supported');
        if (typeof tool.id !== 'string' || !tool.id.trim() || tool.id.length > 256 || ids.has(tool.id)) throw new BadRequestException('Invalid tool call id');
        ids.add(tool.id);
        call(tool.function);
      }
    }
    if (message.function_call !== undefined) {
      if (message.role !== 'assistant') throw new BadRequestException('Invalid assistant function call');
      call(message.function_call);
    }
    if (message.role === 'tool') {
      if (typeof message.tool_call_id !== 'string' || !message.tool_call_id.trim() || message.tool_call_id.length > 256) throw new BadRequestException('Invalid tool result id');
    } else if (message.tool_call_id !== undefined) throw new BadRequestException('Unexpected tool result id');
    if (message.role === 'function' && message.name === undefined) throw new BadRequestException('Function result name is required');
    if (typeof message.content !== 'string' && !(message.role === 'assistant' && (message.content === null || message.content === undefined) && (message.tool_calls !== undefined || message.function_call !== undefined || typeof message.refusal === 'string' && message.refusal.length > 0))) throw new NotImplementedException('Only text and assistant tool-call content are supported');
    return structuredClone(message);
  });
}

/**
 * 验证 OpenAI 函数声明/选择及结构化响应格式，不改变外部 JSON。
 * @param body 原始或最终 wire 的 Chat 请求体。
 * @returns 成功后返回；非法值 400，未实现的工具类型 501。
 */
export function validateChatExtensions(body: Input): void {
  // toolNames/functionNames 用于精确确认命名选择确实在本请求声明中。
  const toolNames = new Set<string>();
  const functionNames = new Set<string>();
  for (const [field, names] of [['tools', toolNames], ['functions', functionNames]] as const) {
    if (body[field] === undefined) continue;
    if (!Array.isArray(body[field]) || body[field].length > 128) throw new BadRequestException('Invalid function declarations');
    for (const entry of body[field]) {
      const tool = field === 'tools' ? object(entry) : undefined;
      if (tool) { only(tool, ['type', 'function']); if (tool.type !== 'function') throw new NotImplementedException('Only function tools are supported'); }
      const declared = declaration(tool ? tool.function : entry);
      if (names.has(declared)) throw new BadRequestException('Duplicate function declaration');
      names.add(declared);
    }
  }
  if (body.parallel_tool_calls !== undefined && typeof body.parallel_tool_calls !== 'boolean') throw new BadRequestException('Invalid parallel_tool_calls');
  if (body.tool_choice !== undefined) {
    if (typeof body.tool_choice === 'string') {
      if (!['auto', 'none', 'required'].includes(body.tool_choice)) throw new BadRequestException('Invalid tool_choice');
    } else {
      const choice = object(body.tool_choice);
      only(choice, ['type', 'function']);
      const fn = object(choice.function);
      only(fn, ['name']);
      name(fn.name);
      if (choice.type !== 'function' || !toolNames.has(fn.name as string)) throw new BadRequestException('Invalid named tool choice');
    }
  }
  if (body.function_call !== undefined) {
    if (typeof body.function_call === 'string') {
      if (!['auto', 'none'].includes(body.function_call)) throw new BadRequestException('Invalid function_call');
    } else {
      const choice = object(body.function_call);
      only(choice, ['name']);
      name(choice.name);
      if (!functionNames.has(choice.name as string)) throw new BadRequestException('Invalid named function choice');
    }
  }
  if (body.response_format !== undefined) {
    const format = object(body.response_format);
    only(format, ['type', 'json_schema']);
    if (typeof format.type !== 'string') throw new BadRequestException('Invalid response format');
    if (!['text', 'json_object', 'json_schema'].includes(format.type)) throw new NotImplementedException('This response format is not supported');
    if (format.type === 'json_schema') {
      const definition = object(format.json_schema);
      only(definition, ['name', 'description', 'schema', 'strict']);
      name(definition.name);
      schema(definition.schema);
      if (definition.description !== undefined && typeof definition.description !== 'string' || definition.strict !== undefined && definition.strict !== null && typeof definition.strict !== 'boolean') throw new BadRequestException('Invalid response schema options');
    } else if (format.json_schema !== undefined) throw new BadRequestException('Unexpected response schema');
  }
}

/**
 * 未适配厂商不能把本片 OpenAI 工具协议当成普通文字偷偷发出。
 * @param type 渠道真实类型；省略按旧 OpenAI 处理。
 * @param body 原始或最终请求，类型检查不改变旧文字请求。
 * @returns OpenAI 或旧文字通过，其他厂商的新协议明确 501。
 */
export function assertChatCapabilities(type: number | undefined, body: Input): void {
  if (type === undefined || type === 1) return;
  if (chatExtensionFields.some((field) => body[field] !== undefined) || Array.isArray(body.messages) && body.messages.some((entry) => {
    const message = object(entry);
    return ['tool', 'function'].includes(String(message.role)) || Object.keys(message).some((field) => field !== 'role' && field !== 'content');
  })) throw new NotImplementedException('Tools and structured formats are not implemented for this provider');
}
