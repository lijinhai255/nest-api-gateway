/** isolatedHelpers仅在QuickJS内部创建纯JSON工具，无Node对象、进程、文件或网络桥。 */
export const isolatedHelpers = `
'use strict';
// Go v1禁止eval/Function及其普通/async/generator构造器；宿主C API仍可加载受控模块。
const __denyDynamicCode = function() { throw new EvalError('Dynamic code compilation is unavailable'); };
for (const fn of [function(){}, async function(){}, function*(){}, async function*(){}]) Object.defineProperty(Object.getPrototypeOf(fn), 'constructor', { value: __denyDynamicCode, writable: false, configurable: false });
Object.defineProperty(globalThis, 'eval', { value: __denyDynamicCode, writable: false, configurable: false });
Object.defineProperty(globalThis, 'Function', { value: __denyDynamicCode, writable: false, configurable: false });
// TextEncoder按UTF-8编码，未配对代理项替换为U+FFFD；实现位于解释器内，不桥接Node。
globalThis.TextEncoder = class TextEncoder { encode(value = '') { const bytes = []; for (const character of String(value)) { let point = character.codePointAt(0); if (point >= 0xD800 && point <= 0xDFFF) point = 0xFFFD; if (point < 0x80) bytes.push(point); else if (point < 0x800) bytes.push(0xC0 | point >> 6, 0x80 | point & 63); else if (point < 0x10000) bytes.push(0xE0 | point >> 12, 0x80 | point >> 6 & 63, 0x80 | point & 63); else bytes.push(0xF0 | point >> 18, 0x80 | point >> 12 & 63, 0x80 | point >> 6 & 63, 0x80 | point & 63); } return new Uint8Array(bytes); } };
const __hostState = { keywords: Object.create(null), attachments: [] };
globalThis.utils = Object.freeze({
 json: Object.freeze({ clone(value) { return JSON.parse(JSON.stringify(value)); } }),
 attachments() { return __hostState.attachments; },
 mediaText() { throw new Error('HOST_CAPABILITY_UNAVAILABLE: media text extraction'); },
 keywords(name, text, options) {
  const values = __hostState.keywords[name] || [];
  const sensitive = options && options.caseSensitive === true;
  const haystack = sensitive ? String(text) : String(text).toLowerCase();
  return values.filter(word => haystack.includes(sensitive ? word : word.toLowerCase()));
 },
 fetch() { throw new Error('HOST_CAPABILITY_UNAVAILABLE: network access'); }
});
`;
