/** 十进制有理数仅用于额度计算，不依赖浮点相乘。 */
export type Decimal = { n: bigint; d: bigint };
/** Go单请求饱和上限；钱包另用JS安全整数范围。 */
export const MAX_REQUEST_QUOTA = 2147483647;
/**
 * 将JSON数字的最短十进制表示转换成精确分数。
 * @param value 经配置校验的非负数字或十进制字符串。
 * @returns 精确分子/分母；不接受Infinity、负数或过长指数。
 */
export function decimal(value: number | string): Decimal {
    // text/match 保存十进制系数和指数，禁止任意表达式进入金额运算。
    const text = String(value);
    const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/iu.exec(text);
    if (!match || text.length > 256) throw new Error("Invalid decimal price");
    // exponent 决定小数位，限制1024避免BigInt资源放大。
    const exponent = Number(match[3] ?? 0) - (match[2]?.length ?? 0);
    if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 1024) throw new Error("Invalid decimal exponent");
    const coefficient = BigInt(match[1] + (match[2] ?? ""));
    return exponent >= 0 ? { n: coefficient * 10n ** BigInt(exponent), d: 1n } : { n: coefficient, d: 10n ** BigInt(-exponent) };
}
/** @param a 第一价格。 @param b 第二价格。 @returns 精确和。 */
export function add(a: Decimal, b: Decimal): Decimal {
    return { n: a.n * b.d + b.n * a.d, d: a.d * b.d };
}
/** @param a 第一倍率。 @param b 第二倍率。 @returns 精确积。 */
export function multiply(a: Decimal, b: Decimal): Decimal {
    return { n: a.n * b.n, d: a.d * b.d };
}
/** @param value 非负金额。 @param ceil 预算为true向上取整且溢出拒绝，结算默认Go半入/饱和。 @returns Go单请求int32整数。 */
export function quota(value: Decimal, ceil = false): number {
    if (value.n < 0n) throw new Error("Negative quota");
    // rounded 实现非负半入，先保持BigInt避免安全整数边界损失。
    const rounded = ceil ? (value.n + value.d - 1n) / value.d : (value.n * 2n + value.d) / (value.d * 2n);
    if (ceil && rounded > BigInt(MAX_REQUEST_QUOTA)) throw new Error("Request pricing budget exceeds the Go quota limit");
    return Number(rounded > BigInt(MAX_REQUEST_QUOTA) ? BigInt(MAX_REQUEST_QUOTA) : rounded);
}
