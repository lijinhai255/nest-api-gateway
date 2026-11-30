/**
 * 优先级算法移植自 QuantumNous/new-api 的 model/channel_priority.go。
 * 原项目使用 GNU AGPL v3；完整原许可证保留在同目录 UPSTREAM-LICENSE.txt。
 * 来源：https://github.com/QuantumNous/new-api/blob/main/model/channel_priority.go
 */
import { BadRequestException, ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { integer } from '../../common/input.js';

/** 优先级快照条目；null按有效零排序，撤销时仍恢复null本身。 */
export interface PriorityItem {
  /** 渠道主键。 */ id: number;
  /** JavaScript安全整数或Go原始空优先级。 */ priority: number | null;
}
/** 优先级移动产生的可逆修改。 */
export interface PriorityChange extends PriorityItem {
  /** 修改前原始值，用于精确撤销与并发检查。 */ previous: number | null;
}
/** 前端拖动、预览或撤销请求。 */
export interface PriorityMove {
  /** 服务器完整快照摘要，持久化层要求精确匹配。 */ revision?: string;
  /** 移动的渠道，撤销时省略。 */ id?: number;
  /** 目标渠道，撤销时省略。 */ target_id?: number;
  /** 按降序层级定位before/after/same。 */ position?: string;
  /** true仅计算结果，不持久化。 */ preview?: boolean;
  /** 撤销时逐条验证previous，不能同时提交普通移动字段。 */ restore?: PriorityChange[];
}
/** 与Go maxSortablePriority一致；中间运算使用BigInt防止±边界相减丢精度。 */
const maximum = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * 对原始快照生成与Go相同字段顺序的SHA-256版本。
 * @param items 按id升序读取的完整渠道快照。
 * @returns 十六进制revision，不包含任何渠道凭证。
 */
export function priorityRevision(items: PriorityItem[]): string {
  return createHash('sha256').update(JSON.stringify(items.map(item => ({ id: item.id, priority: item.priority })))).digest('hex');
}

/**
 * 保留空值并验证安全整数优先级。
 * @param value HTTP或数据库优先级值。
 * @returns null或安全整数；不执行字符串隐式转换。
 * @throws BadRequestException 无效数字时拒绝。
 */
function priority(value: unknown): number | null { return value === null ? null : integer(value, 0, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER); }

/**
 * 移植Go最小位移算法：保持同优先级渠道整层，邻层连续时移动涉及渠道最少的一侧。
 * @param items 原始全量快照，null视为有效0。
 * @param move 拖动、同层移动或精确撤销请求，不直接执行数据库副作用。
 * @returns 按原快照顺序排列的修改，已有槽位/同层无变化时为空数组。
 * @throws BadRequestException 参数或安全范围非法；ConflictException 撤销previous不匹配。
 */
export function planPriorityMove(items: PriorityItem[], move: PriorityMove): PriorityChange[] {
  // byId 保存原始空值；values 使用BigInt参与移动规划，避免JSON安全边界溢出。
  const byId = new Map(items.map(item => [item.id, { ...item, priority: priority(item.priority) }]));
  if (byId.size !== items.length) throw new BadRequestException('Invalid channel priority snapshot');
  if (move.restore !== undefined && !Array.isArray(move.restore)) throw new BadRequestException('Invalid priority restore');
  if (move.restore?.length) {
    if (move.id || move.target_id || move.position) throw new BadRequestException('Invalid channel priority move');
    const seen = new Set<number>();
    const changes: PriorityChange[] = [];
    for (const change of move.restore) {
      const item = byId.get(change.id);
      if (!item || seen.has(change.id)) throw new BadRequestException('Invalid priority restore');
      const next = priority(change.priority);
      if (item.priority !== change.previous) throw new ConflictException('Channel priorities changed. Refresh and try again.');
      seen.add(change.id);
      if (item.priority !== next) changes.push({ id: change.id, previous: item.priority, priority: next });
    }
    return changes;
  }
  // item/target 必须是两个真实渠道，定位只允许Go公开的三个枚举值。
  const item = byId.get(move.id ?? 0);
  const target = byId.get(move.target_id ?? 0);
  if (!item || !target || item.id === target.id || !['before', 'after', 'same'].includes(move.position ?? '')) throw new BadRequestException('Invalid channel priority move');
  const values = new Map(items.map(entry => [entry.id, BigInt(entry.priority ?? 0)]));
  const itemValue = BigInt(item.priority ?? 0);
  const targetValue = BigInt(target.priority ?? 0);
  if (move.position === 'same') values.set(item.id, targetValue);
  else {
    // counts/levels 按有效整数层统计除移动对象外的渠道，保留同层不拆分。
    const counts = new Map<bigint, number>();
    for (const entry of items) if (entry.id !== item.id) {
      const value = BigInt(entry.priority ?? 0); counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    const levels = [...counts.keys()].sort((a, b) => a > b ? -1 : a < b ? 1 : 0);
    let index = levels.indexOf(targetValue); if (move.position === 'after') index++;
    let hi = index > 0 ? levels[index - 1]! : maximum + 1n;
    let lo = index < levels.length ? levels[index]! : -maximum - 1n;
    if (itemValue < hi && itemValue > lo) return [];
    if (hi - lo < 2n) {
      // up/down 查找相邻连续层到可空出一格的位置，并按涉及渠道数比较代价。
      let up = index - 1; let down = index; let upCost = 0; let downCost = 0;
      for (; up >= 0; up--) {
        upCost += counts.get(levels[up]!)!;
        if ((up === 0 && levels[up]! < maximum) || (up > 0 && levels[up - 1]! - levels[up]! > 1n)) break;
      }
      for (; down < levels.length; down++) {
        downCost += counts.get(levels[down]!)!;
        if ((down === levels.length - 1 && levels[down]! > -maximum) || (down + 1 < levels.length && levels[down]! - levels[down + 1]! > 1n)) break;
      }
      const canUp = up >= 0 && index > 0; const canDown = down < levels.length && index < levels.length;
      if (!canUp && !canDown) throw new BadRequestException('Channel priority is outside the sortable range');
      if (canUp && (!canDown || upCost < downCost)) {
        for (const [id, value] of values) if (id !== item.id && value >= levels[index - 1]! && value <= levels[up]!) values.set(id, value + 1n);
        hi++;
      } else {
        for (const [id, value] of values) if (id !== item.id && value <= levels[index]! && value >= levels[down]!) values.set(id, value - 1n);
        lo--;
      }
    }
    // value 在内部槽取中点，顶部/底部按Go规则留10级间隔但不越界。
    let value = lo + (hi - lo) / 2n;
    if (index === 0) value = lo + 10n > maximum ? maximum : lo + 10n;
    else if (index === levels.length) value = hi - 10n < -maximum ? -maximum : hi - 10n;
    values.set(item.id, value);
  }
  return items.flatMap(entry => values.get(entry.id)! === BigInt(entry.priority ?? 0) ? [] : [{ id: entry.id, previous: entry.priority, priority: Number(values.get(entry.id)!) }]);
}
