import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import { integer } from '../../common/input.js';

/** 选择器仅读取优先级和白名单metadata；调用方SQL必须先过滤启用状态/模型/组。 */
type Candidate = { priority?: unknown; payload?: Record<string, unknown> };

/**
 * 沿用Go最高优先级层内weight+10抽签，null优先级按零处理。
 * @param rows 已过滤启用状态、模型和分组的候选渠道。
 * @param draw 可选上界抽签函数，默认Node密码学随机整数；测试可确定性验证权重边界。
 * @returns 真实最高层候选对象，不跨组、不重试。
 * @throws ServiceUnavailableException 无候选；BadRequestException 无效权重或范围。
 */
export function chooseChannel<T extends Candidate>(rows: T[], draw: (maximum: number) => number = randomInt): T {
  if (!rows.length) throw new ServiceUnavailableException('No enabled channel supports this model and group');
  // levels 统一有损转换前的安全范围；highest/tier 保证低优先级再大权重也不能抢占。
  const levels = rows.map(row => integer(Number(row.priority ?? 0), 0, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER));
  const highest = Math.max(...levels);
  const tier = rows.filter((_, index) => levels[index] === highest);
  const weights = tier.map(row => integer(Number(row.payload?.weight ?? 0), 0, 0, 1_000_000_000) + 10);
  const total = weights.reduce((sum, value) => sum + value, 0);
  if (!Number.isSafeInteger(total) || total >= 2 ** 48) throw new BadRequestException('Channel weight sum exceeds supported range');
  // ticket 与Go源码相同：逐项减weight+10，首次<=0命中；保留原边界行为。
  let ticket = draw(total);
  if (!Number.isSafeInteger(ticket) || ticket < 0 || ticket >= total) throw new BadRequestException('Invalid channel selection ticket');
  for (let index = 0; index < tier.length; index++) { ticket -= weights[index]!; if (ticket <= 0) return tier[index]!; }
  return tier[tier.length - 1]!;
}
