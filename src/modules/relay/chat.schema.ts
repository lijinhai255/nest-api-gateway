import type { SchemaObject } from '@nestjs/swagger';

/** 函数名/命名schema的实际入口约束，只声明公开协议值。 */
const name: SchemaObject = { type: 'string', pattern: '^[a-zA-Z0-9_-]{1,64}$', maxLength: 64 };
/** 完整/截断工具调用的参数保持字符串，网关不解析或执行。 */
const call: SchemaObject = { type: 'object', required: ['name', 'arguments'], additionalProperties: false, properties: { name, arguments: { type: 'string', description: '原始参数字符串；可能是被length截断的JSON，网关不执行' } } };
/** 函数声明内的任意JSON schema作为数据透传，深度最多32，整个输入64KiB。 */
const declaration: SchemaObject = { type: 'object', required: ['name'], additionalProperties: false, properties: { name, description: { type: 'string' }, parameters: { oneOf: [{ type: 'object', additionalProperties: true }, { type: 'null' }], description: '现代tools顶层null按Go省略；legacy functions原文保留null' }, strict: { oneOf: [{ type: 'boolean' }, { type: 'null' }] } } };
/** 现代工具只支持function；web/search/custom等外部工具没有执行宿主。 */
const tool: SchemaObject = { type: 'object', required: ['type', 'function'], additionalProperties: false, properties: { type: { type: 'string', enum: ['function'] }, function: declaration } };
/** 当前SDK/Playground共用请求契约，不把JSON schema当作网关校验代码。 */
export const chatSchema: SchemaObject = {
  type: 'object' as const,
  required: ['model', 'messages'],
  properties: {
    model: { type: 'string' as const, description: '启用渠道中的对外模型名' },
    messages: {
      type: 'array' as const, minItems: 1, maxItems: 200,
      items: {
        type: 'object' as const, required: ['role'], additionalProperties: false,
        properties: {
          role: { type: 'string' as const, enum: ['system', 'user', 'assistant', 'developer', 'tool', 'function'] },
          content: { oneOf: [{ type: 'string' }, { type: 'null' }], description: '纯文本；assistant工具调用或拒绝时可省略/null；其他角色必须字符串' },
          name,
          tool_call_id: { type: 'string', maxLength: 256, description: 'tool结果必须引用SDK已收到的调用ID' },
          tool_calls: { type: 'array', minItems: 1, maxItems: 128, items: { type: 'object', required: ['id', 'type', 'function'], additionalProperties: false, properties: { id: { type: 'string', maxLength: 256 }, type: { type: 'string', enum: ['function'] }, function: call } } },
          function_call: call,
          refusal: { oneOf: [{ type: 'string' }, { type: 'null' }], description: '仅assistant可重放SDK回复的refusal' },
        },
      },
    },
    tools: { type: 'array' as const, maxItems: 128, items: tool, description: '仅OpenAI渠道支持；网关只转发，不执行函数' },
    tool_choice: { oneOf: [{ type: 'string', enum: ['auto', 'none', 'required'] }, { type: 'object', required: ['type', 'function'], additionalProperties: false, properties: { type: { type: 'string', enum: ['function'] }, function: { type: 'object', required: ['name'], additionalProperties: false, properties: { name } } } }] },
    parallel_tool_calls: { type: 'boolean' as const },
    functions: { type: 'array' as const, maxItems: 128, items: declaration, description: '旧版OpenAI functions协议；不执行函数' },
    function_call: { oneOf: [{ type: 'string', enum: ['auto', 'none'] }, { type: 'object', required: ['name'], additionalProperties: false, properties: { name } }] },
    response_format: { oneOf: [{ type: 'object', required: ['type'], additionalProperties: false, properties: { type: { type: 'string', enum: ['text', 'json_object'] } } }, { type: 'object', required: ['type', 'json_schema'], additionalProperties: false, properties: { type: { type: 'string', enum: ['json_schema'] }, json_schema: { type: 'object', required: ['name', 'schema'], additionalProperties: false, properties: { name, description: { type: 'string' }, schema: { type: 'object', additionalProperties: true }, strict: { oneOf: [{ type: 'boolean' }, { type: 'null' }] } } } } }], description: '仅OpenAI渠道支持；保留上游refusal/length，不承诺被拒绝或截断的内容符合schema' },
    stream: { type: 'boolean' as const, default: false },
    stream_options: { type: 'object', additionalProperties: false, properties: { include_usage: { type: 'boolean', description: '出站强制true以确认真实用量' } } },
    max_tokens: { type: 'integer' as const, minimum: 1, maximum: 8192, default: 1024 },
    max_completion_tokens: { type: 'integer' as const, minimum: 1, maximum: 8192 },
    temperature: { type: 'number' as const, minimum: 0, maximum: 2 },
    top_p: { type: 'number' as const, minimum: 0, maximum: 1 },
    frequency_penalty: { type: 'number' as const, minimum: -2, maximum: 2 },
    presence_penalty: { type: 'number' as const, minimum: -2, maximum: 2 },
    seed: { type: 'integer' as const },
    reasoning_effort: { type: 'string' as const, enum: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'], description: '原生Gemini当前仅支持none，其他档位在扣费前拒绝' },
    stop: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' }, maxItems: 4 }] },
  },
};
