import { BadRequestException } from '@nestjs/common';
import { validateSchemaKeyOrder } from './schema-key-order.js';

/** JSON对象仅供原文数值核对，不替换Nest已解析的业务请求体。 */
type Document = Record<string, unknown>;

/**
 * 把十进制数字写法归一为符号、有效数字和指数；不构造10的巨大次幂。
 * @param lexeme JSON原始数字或JSON.stringify产生的有限数字。
 * @returns 同值写法共享的短规范形式；非零超大指数返回undefined，与任何可序列化JS数值不等。
 */
function decimal(lexeme: string): string | undefined {
  // parts 分别捕获符号/整数/小数/指数；JSON.parse已验证原文语法，这里仍失败关闭。
  const parts = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/u.exec(lexeme);
  if (!parts) return undefined;
  const fraction = parts[3] ?? '';
  const digits = (parts[2]! + fraction).replace(/^0+/u, '');
  if (!digits) return '0';
  const significant = digits.replace(/0+$/u, '');
  const exponent = parts[4] ?? '0';
  // 默认100KiB HTTP体内的小数位最多约十万；八位以上指数不可能靠去零变成JS可表示的同值数。
  if (exponent.replace(/^[+-]?0*/u, '').length > 8) return undefined;
  const scale = BigInt(exponent) - BigInt(fraction.length) + BigInt(digits.length - significant.length);
  return `${parts[1]}${significant}e${scale}`;
}

/** @param value 原JSON节点。 @returns 对象时返回视图，其他值缺省，由业务parser校验结构。 */
function record(value: unknown): Document | undefined { return value && typeof value === 'object' && !Array.isArray(value) ? value as Document : undefined; }

/**
 * 防止Go RawMessage schema在Node HTTP解析时悄悄丢失精度。
 * @param rawBody Nest rawBody:true保存的原始JSON字节；内部直接调用没有原文时省略，不宣称原词法保证。
 * @returns 数字十进制值与实际JSON序列化相等时通过；不改变请求、不查询DB、不调用上游。
 * @throws BadRequestException schema数字被舍入/溢出/下溢，或原文JSON非法时固定400；不回显原始数字或正文。
 */
export function validateRawSchemaNumbers(rawBody?: Uint8Array): void {
  if (rawBody === undefined) return;
  // sources按真正JSON holder与字段关联数字原文，避免普通message字符串或其他字段触发schema检查。
  const sources = new WeakMap<object, Map<string, string>>();
  let parsed: unknown;
  // text与Nest读取的JSON相同，供数值和键序检查共用；不交给插件或日志。
  const text = Buffer.from(rawBody).toString('utf8');
  try {
    // Node24 reviver context.source只在原始primitive上提供；不依赖字符串搜索或伪造客户元数据。
    const parse = JSON.parse as (text: string, reviver: (this: object, key: string, value: unknown, context?: { source?: string }) => unknown) => unknown;
    parsed = parse(text, function (key, value, context) {
      if (typeof value === 'number' && typeof context?.source === 'string') {
        const fields = sources.get(this) ?? new Map<string, string>();
        fields.set(key, context.source);
        sources.set(this, fields);
      }
      return value;
    });
  } catch { throw new BadRequestException('Invalid chat JSON'); }
  validateSchemaKeyOrder(text);
  /** @param value schema中的JSON节点。 @param depth 有界遍历深度。 @returns 检查该节点的原文数字，不执行schema。 */
  const visit = (value: unknown, depth = 0): void => {
    if (!value || typeof value !== 'object') return;
    if (depth > 32) throw new BadRequestException('Chat schema exceeds limits');
    for (const [field, child] of Object.entries(value)) {
      if (typeof child === 'number') {
        const original = sources.get(value)?.get(field);
        if (original === undefined || !Number.isFinite(child) || decimal(original) === undefined || decimal(original) !== decimal(JSON.stringify(child))) throw new BadRequestException('Chat schema number cannot be represented safely');
      } else visit(child, depth + 1);
    }
  };
  // 只核对tools.function.parameters、旧functions.parameters和response_format.json_schema.schema。
  const body = record(parsed);
  if (!body) return;
  if (Array.isArray(body.tools)) for (const tool of body.tools) visit(record(record(tool)?.function)?.parameters);
  if (Array.isArray(body.functions)) for (const fn of body.functions) visit(record(fn)?.parameters);
  visit(record(record(body.response_format)?.json_schema)?.schema);
}
