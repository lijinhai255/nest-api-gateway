import { BadRequestException } from '@nestjs/common';
import { decimal } from './pricing.decimal.js';
import type { PriceAdmission, PriceSnapshot } from './pricing.types.js';

/**
 * 冻结Go的免费预耗策略；表达式计算零与Go FreeModel是两个不同事实。
 * @param options 当前已解密设置，省略开关按Go默认true。
 * @param price 已确定最终计费模式的快照。
 * @returns 仅非秘密的准入条件，不改变价格或余额。
 */
export function goPriceAdmission(options: Record<string, string>, price: Pick<PriceSnapshot, 'mode'|'modelRatio'|'groupRatio'|'modelPrice'>): PriceAdmission {
  // flag来自服务端配置，不能把损坏值默认为免费。
  const flag = options['quota_setting.enable_free_model_pre_consume'] ?? 'true';
  if (!['true', 'false'].includes(flag)) throw new BadRequestException('Invalid free model pre-consume policy');
  // zero只用于已验证十进制的零比较，不经过Number下溢。
  const zero = (value: string): boolean => decimal(value).n === 0n;
  const freeModel = price.mode !== 'legacy' && flag === 'false' && (zero(price.groupRatio) || price.mode === 'fixed' && zero(price.modelPrice ?? '') || price.mode === 'ratio' && zero(price.modelRatio));
  return { source: price.mode === 'legacy' ? 'legacy' : 'go', freeModelPreConsume: flag === 'true', freeModel, requirePositiveWallet: price.mode !== 'legacy' && !freeModel };
}

/**
 * 新预留只接受与最终价格一致的完整准入事实，不信任单个freeModel标志。
 * @param price 已通过倍率/模式校验的内部新快照；缺失字段的旧快照只走严格钱包fallback。
 * @returns 通过时无修改；不读取当前设置、不重新解释已持久账本。
 * @throws 有字段但形状、来源或免费分类自相矛盾时400，出站前拒绝。
 */
export function validatePriceAdmission(price: PriceSnapshot): void {
  if (price.admission === undefined) return;
  // candidate只允许既定四个标量，损坏或夹带元数据不能落入新账本。
  const candidate: unknown = price.admission;
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) throw new BadRequestException('Invalid price admission');
  const values = candidate as Record<string, unknown>;
  const keys = ['source','freeModelPreConsume','freeModel','requirePositiveWallet'];
  if (Object.keys(values).length !== keys.length || keys.some(key => !Object.hasOwn(values,key)) || typeof values.freeModelPreConsume !== 'boolean' || typeof values.freeModel !== 'boolean' || typeof values.requirePositiveWallet !== 'boolean') throw new BadRequestException('Invalid price admission');
  // 只使用原快照中冻结的开关重建分类，后来的设置不会影响在途请求。
  const expected = goPriceAdmission({'quota_setting.enable_free_model_pre_consume':String(values.freeModelPreConsume)},price);
  if (keys.some(key => values[key] !== expected[key as keyof PriceAdmission])) throw new BadRequestException('Price admission does not match the final price');
}
