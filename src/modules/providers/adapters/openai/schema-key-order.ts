import { BadRequestException } from '@nestjs/common';

/** JSON结构路径只在本次原文扫描内使用，不持久化客户键名。 */
type JsonPath = (string | number)[];

/** @param path 从HTTP JSON根到当前节点的路径。 @returns 仅三个已支持的RawMessage schema位置为true。 */
function schemaPath(path: JsonPath): boolean {
  return path.length === 4 && path[0] === 'tools' && typeof path[1] === 'number' && path[2] === 'function' && path[3] === 'parameters'
    || path.length === 3 && path[0] === 'functions' && typeof path[1] === 'number' && path[2] === 'parameters'
    || path.length === 3 && path[0] === 'response_format' && path[1] === 'json_schema' && path[2] === 'schema';
}

/**
 * 检查已通过JSON.parse的原文中schema键序：JS会排序整数键、合并重复键，不可冒充Go RawMessage保序。
 * @param text 已验证语法的原始JSON文本，业务仍使用Nest的对象，不在此构造替代请求。
 * @returns 当前JSON可无损保留schema键序时完成；不能表示的有效schema明确400。
 * @throws BadRequestException schema含重复键/会被JS重排的顺序，或结构深度超过有界扫描能力。
 */
export function validateSchemaKeyOrder(text: string): void {
  // position始终向前，只扫描原文一次；JSON语法已经由带reviver的JSON.parse验证。
  let position = 0;
  /** @returns 跳过合法JSON空白，保持下一token位置。 */
  const spaces = (): void => { while (position < text.length && /\s/u.test(text[position]!)) position++; };
  /** @returns 解码一个JSON字符串；反斜杠后的字符整体跳过，不被内部括号/引号误导。 */
  const string = (): string => {
    const start = position++;
    while (position < text.length) {
      const character = text[position++]!;
      if (character === '\\') position++;
      else if (character === '"') return JSON.parse(text.slice(start, position)) as string;
    }
    throw new BadRequestException('Invalid chat JSON');
  };
  /** @param path 当前token的结构路径。 @param insideSchema true表示该节点属于受支持schema。 @returns 消费当前值并核对schema对象键序。 */
  const value = (path: JsonPath, insideSchema: boolean): void => {
    if (path.length > 512) throw new BadRequestException('Chat JSON exceeds limits');
    spaces();
    const checking = insideSchema || schemaPath(path);
    if (text[position] === '{') {
      position++;
      const keys: string[] = [];
      spaces();
      while (text[position] !== '}') {
        const key = string();
        keys.push(key);
        spaces();
        position++; // 已验证的冒号。
        value([...path, key], checking);
        spaces();
        if (text[position] !== ',') break;
        position++;
        spaces();
      }
      position++;
      if (checking) {
        // fromEntries安全建立__proto__等自有键；Object.keys给出实际JS序列化顺序。
        const serializedKeys = Object.keys(Object.fromEntries(keys.map((key) => [key, null])));
        if (serializedKeys.length !== keys.length || serializedKeys.some((key, index) => key !== keys[index])) throw new BadRequestException('Chat schema key order is not supported');
      }
    } else if (text[position] === '[') {
      position++;
      let index = 0;
      spaces();
      while (text[position] !== ']') {
        value([...path, index++], checking);
        spaces();
        if (text[position] !== ',') break;
        position++;
      }
      position++;
    } else if (text[position] === '"') string();
    else { while (position < text.length && !/[\s,}\]]/u.test(text[position]!)) position++; }
  };
  value([], false);
}
