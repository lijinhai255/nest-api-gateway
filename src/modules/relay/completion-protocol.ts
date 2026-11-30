/** 回复对象只来自有界上游 JSON；此模块不返回厂商私有错误内容。 */
type Document = Record<string, unknown>;

/** @returns 统一协议失败，不把工具参数或上游响应拼入错误。 */
function invalid(): never { throw new Error('Invalid upstream tool completion'); }
/** @param value 上游 JSON 节点。 @returns 非数组对象，否则统一失败。 */
function record(value: unknown): Document { if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(); return value as Document; }
/** @param value 完整调用的函数名。 @returns 仅验证公开函数名语法。 */
function validName(value: unknown): void { if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/u.test(value)) invalid(); }
/** @param value 单个完整/截断函数调用。 @returns 参数必须保持原字符串，不解析 JSON。 */
function validFunction(value: unknown): void { const fn = record(value); validName(fn.name); if (typeof fn.arguments !== 'string') invalid(); }
/** @param reason 工具输出的结束标记。 @param modern 是否包含现代 tool_calls。 @param legacy 是否包含旧 function_call。 @returns 只接受真实已结束的支持标记。 */
function terminal(reason: unknown, modern: boolean, legacy: boolean): void {
  if (typeof reason !== 'string' || !['stop', 'length', 'content_filter', 'tool_calls', 'function_call'].includes(reason) || reason === 'tool_calls' && !modern || reason === 'function_call' && !legacy) invalid();
}

/**
 * 验证同步工具响应的必要关联字段，不重写 refusal/参数或伪造调用。
 * @param body 已完整读取且大小受限的原始上游回答。
 * @returns 校验通过；纯文字回复维持旧协议宽度。
 */
export function validateCompletionTools(body: Document): void {
  if (!Array.isArray(body.choices)) invalid();
  for (const entry of body.choices) {
    // choice/message 保留全部原始字段，只检查真正存在的工具协议。
    const choice = record(entry);
    if (choice.message === undefined) continue;
    const message = record(choice.message);
    const tools = message.tool_calls;
    const legacy = message.function_call !== undefined && message.function_call !== null;
    let modern = false;
    if (tools !== undefined && tools !== null) {
      if (!Array.isArray(tools) || tools.length > 128) invalid();
      modern = tools.length > 0;
      // ids 在当前 choice 内唯一；不同 choice 是不同候选而非重复执行。
      const ids = new Set<string>();
      for (const entry of tools) {
        const tool = record(entry);
        if (tool.type !== 'function' || typeof tool.id !== 'string' || !tool.id.trim() || tool.id.length > 256 || ids.has(tool.id)) invalid();
        ids.add(tool.id);
        validFunction(tool.function);
      }
    }
    if (legacy) validFunction(message.function_call);
    if (modern && legacy) invalid();
    if (modern || legacy || choice.finish_reason === 'tool_calls' || choice.finish_reason === 'function_call') terminal(choice.finish_reason, modern, legacy);
  }
}

/** ToolFragments 保存 SDK 会拼接的必要字段，仅供完整性检查，永不替换原帧。 */
interface ToolFragments {
  /** 按分片拼接的调用 ID，最大 256 字符。 */ id: string;
  /** 上游函数类型；可在后续片补齐，但不能改成其他类型。 */ type?: string;
  /** 按分片拼接的函数名，最大 64 字符。 */ name: string;
  /** 参数 UTF8 字节累计，仅计界限；不保留第二份参数正文。 */ argumentBytes: number;
  /** 是否收到过参数字段，空字符串也算已接收。 */ argumentsSeen: boolean;
}
/** ChoiceFragments 对齐 OpenAI choice index，保留工具索引及真实终态。 */
interface ChoiceFragments {
  /** 当前候选内按 tool index 关联的现代调用。 */ tools: Map<number, ToolFragments>;
  /** 旧 function_call 的拼接状态，未出现时缺省。 */ legacy?: ToolFragments;
  /** 原 finish_reason，未结束时缺省。 */ ended?: string;
}

/** 有界工具流检查器：原始 SSE 始终由 Relay/reply adapter 交付，不在此重分块。 */
export class ToolStreamState {
  /** choices 最多 64 个，与 reply adapter 输出上限一致。 */
  private readonly choices = new Map<number, ChoiceFragments>();
  /** argumentBytes 所有候选参数合计最多 2 MiB，避免大工具流产生无界状态。 */
  private argumentBytes = 0;

  /**
   * 累加一次函数碎片；只保留短身份，不储存完整工具参数。
   * @param target 当前调用关联状态。
   * @param value 单次 delta.function 或旧 function_call。
   * @returns 更新后完成，参数非字符串或超限立即失败。
   */
  private append(target: ToolFragments, value: unknown): void {
    // fn 保留原分片语义；缺省字段意味着本帧未更新。
    const fn = record(value);
    if (fn.name !== undefined && fn.name !== null) {
      if (typeof fn.name !== 'string') invalid();
      target.name += fn.name;
      if (target.name.length > 64) invalid();
    }
    if (fn.arguments !== undefined && fn.arguments !== null) {
      if (typeof fn.arguments !== 'string') invalid();
      const bytes = Buffer.byteLength(fn.arguments, 'utf8');
      target.argumentBytes += bytes;
      this.argumentBytes += bytes;
      target.argumentsSeen = true;
      if (this.argumentBytes > 2 * 1024 * 1024) invalid();
    }
  }

  /**
   * 检查一帧中的工具身份和结束标记；内容和 usage 由 Relay 按原顺序处理。
   * @param event 已 JSON.parse 的原始 SSE 帧。
   * @returns 检查通过，不改变调用方 event。
   */
  observe(event: Document): void {
    if (event.choices === undefined) return;
    if (!Array.isArray(event.choices) || event.choices.length > 64) invalid();
    // indexes 防止同一帧重复 choice 导致参数被重复拼接。
    const indexes = new Set<number>();
    for (let position = 0; position < event.choices.length; position++) {
      const choice = record(event.choices[position]);
      const index = choice.index === undefined ? position : choice.index;
      if (!Number.isSafeInteger(index) || Number(index) < 0 || Number(index) > 32767 || indexes.has(Number(index))) invalid();
      indexes.add(Number(index));
      const state = this.choices.get(Number(index)) ?? { tools: new Map<number, ToolFragments>() };
      this.choices.set(Number(index), state);
      if (this.choices.size > 64) invalid();
      const delta = choice.delta === undefined || choice.delta === null ? {} : record(choice.delta);
      const tools = delta.tool_calls;
      const legacy = delta.function_call;
      if (state.ended && (tools !== undefined && tools !== null || legacy !== undefined && legacy !== null || typeof delta.content === 'string' && delta.content.length > 0 && (state.tools.size > 0 || state.legacy))) invalid();
      if (tools !== undefined && tools !== null) {
        if (state.legacy || !Array.isArray(tools) || tools.length > 128) invalid();
        // callIndexes 只防本帧重复；后续同索引代表 SDK 要拼接的新分片。
        const callIndexes = new Set<number>();
        for (const entry of tools) {
          const tool = record(entry);
          const toolIndex = tool.index;
          if (!Number.isSafeInteger(toolIndex) || Number(toolIndex) < 0 || Number(toolIndex) > 127 || callIndexes.has(Number(toolIndex))) invalid();
          callIndexes.add(Number(toolIndex));
          const target = state.tools.get(Number(toolIndex)) ?? { id: '', name: '', argumentBytes: 0, argumentsSeen: false };
          state.tools.set(Number(toolIndex), target);
          if (tool.id !== undefined && tool.id !== null) { if (typeof tool.id !== 'string') invalid(); target.id += tool.id; if (target.id.length > 256) invalid(); }
          if (tool.type !== undefined && tool.type !== null) { if (tool.type !== 'function') invalid(); target.type = 'function'; }
          if (tool.function !== undefined) this.append(target, tool.function);
        }
      }
      if (legacy !== undefined && legacy !== null) {
        if (state.tools.size) invalid();
        state.legacy ??= { id: '', name: '', argumentBytes: 0, argumentsSeen: false };
        this.append(state.legacy, legacy);
      }
      if (choice.finish_reason !== undefined && choice.finish_reason !== null && choice.finish_reason !== '') {
        if (typeof choice.finish_reason !== 'string' || state.ended && state.ended !== choice.finish_reason) invalid();
        state.ended = choice.finish_reason;
        if (state.tools.size || state.legacy || ['tool_calls', 'function_call'].includes(state.ended)) terminal(state.ended, state.tools.size > 0, !!state.legacy);
      }
    }
  }

  /**
   * 仅在物理 DONE+EOF 后验证每个工具候选完整终止；length 允许未闭合的参数 JSON。
   * @returns 成功后完成；缺调用身份/参数字段/终态则失败且不伪造完成。
   */
  finalize(): void {
    for (const state of this.choices.values()) {
      if (!state.tools.size && !state.legacy) continue;
      terminal(state.ended, state.tools.size > 0, !!state.legacy);
      const ids = new Set<string>();
      for (const tool of state.tools.values()) {
        if (!tool.id.trim() || tool.type !== 'function' || !tool.argumentsSeen || ids.has(tool.id)) invalid();
        ids.add(tool.id);
        validName(tool.name);
      }
      if (state.legacy) { validName(state.legacy.name); if (!state.legacy.argumentsSeen) invalid(); }
    }
  }
}
