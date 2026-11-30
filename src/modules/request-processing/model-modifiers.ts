/**
 * 对齐Go reasoning.ParseModelModifiers：只剥离连续尾部@key:value段，其余@属于真实模型名。
 * @param model 客户端模型名，不改变其大小写或空白。
 * @returns 不带尾部语法修饰符的范围匹配名称；空base时保留原名。
 */
export function modifierBase(model: string): string { const parts = model.split('@'); let first = parts.length; for (let index = parts.length - 1; index > 0; index--) { const segment = parts[index]!; const colon = segment.indexOf(':'); if (colon < 1 || !/^[A-Za-z][A-Za-z0-9_-]*$/u.test(segment.slice(0, colon))) break; first = index; } if (first === parts.length) return model; return parts.slice(0, first).join('@') || model; }
