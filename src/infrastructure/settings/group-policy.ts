/** GroupPolicy是Go service/group.go的纯配置快照，不以管理员角色放宽分组。 */
export interface GroupPolicy {
  /** 原Go可用组描述全集，包含没有倍率但仍属于用户的历史组；目录查询不作额外删减。 */ descriptions: Record<string, string>;
  /** 可在前端选择的描述/倍率；auto显式声明时倍率为字符串auto。 */ groups: Record<string, { desc: string; ratio: number | 'auto' }>;
  /** 当前用户可访问且存在倍率配置的具体组，不含auto。 */ selectable: string[];
  /** 按全局顺序过滤并去重后的auto实际候选。 */ autoGroups: string[];
  /** 本用户对各具体组的实际倍率，包含GroupGroupRatio覆盖。 */ ratios: Record<string, number>;
}

/**
 * 解析Go JSON对象设置，错误值不能变成宽松的默认策略。
 * @param options 服务端已解密字符串设置。
 * @param key 固定设置名。
 * @param fallback 该项不存在时的Go内置默认。
 * @returns 对象设置；数组/null/标量拒绝。
 */
function map(options: Record<string, string>, key: string, fallback: Record<string, unknown>): Record<string, unknown> {
  // parsed 来源JSON不包含可执行代码，属性访问统一使用own语义。
  const parsed: unknown = Object.hasOwn(options, key) ? JSON.parse(options[key]) as unknown : fallback;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`Invalid group option: ${key}`);
  return parsed as Record<string, unknown>;
}

/**
 * 完整复现Go可用组、特殊增删、用户组和组间倍率规则。
 * @param options 已解密的Go key→string配置；省略项使用原版默认。
 * @param userGroup 数据库当前用户所属组；匿名公开目录传空字符串。
 * @returns 仅供该用户使用的策略快照，role不参与绕过。
 * @throws 配置对象或数字/描述非法时拒绝计算。
 */
export function resolveGroupPolicy(options: Record<string, string>, userGroup: string): GroupPolicy {
  // visible/rates/special 分别是公开描述、全局倍率和所属组特殊授权。
  const visible = map(options, 'UserUsableGroups', { default: 'Default group', vip: 'VIP group' });
  const rates = map(options, 'GroupRatio', { default: 1, vip: 1, svip: 1 });
  const special = map(options, 'group_ratio_setting.group_special_usable_group', {});
  const groupRates = map(options, 'GroupGroupRatio', { vip: { edit_this: 0.9 } });
  // usable 用Map保存顺序并避免__proto__属性影响对象原型。
  const usable = new Map<string, string>();
  for (const [group, desc] of Object.entries(visible)) {
    if (typeof desc !== 'string') throw new Error('Invalid group description');
    usable.set(group, desc);
  }
  if (userGroup) {
    const changes = Object.hasOwn(special, userGroup) ? special[userGroup] : {};
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw new Error('Invalid special group policy');
    for (const [operation, desc] of Object.entries(changes)) {
      if (typeof desc !== 'string') throw new Error('Invalid special group description');
      if (operation.startsWith('-:')) usable.delete(operation.slice(2));
      else usable.set(operation.startsWith('+:') ? operation.slice(2) : operation, desc);
    }
    if (!usable.has(userGroup)) usable.set(userGroup, 'User group');
  }
  // overrides 是所属组→使用组的定价覆盖；不存在时使用全局倍率。
  const overrides = Object.hasOwn(groupRates, userGroup) ? groupRates[userGroup] : {};
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) throw new Error('Invalid group ratio overrides');
  const ratios = new Map<string, number>();
  for (const [group, raw] of Object.entries(rates)) {
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) throw new Error('Invalid group ratio');
    const value: unknown = Object.hasOwn(overrides, group) ? (overrides as Record<string, unknown>)[group] : raw;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error('Invalid user group ratio');
    ratios.set(group, value);
  }
  const selectable = [...usable.keys()].filter((group) => group !== 'auto' && ratios.has(group));
  const groups = Object.fromEntries(selectable.map((group) => [group, { desc: usable.get(group)!, ratio: ratios.get(group)! }])) as GroupPolicy['groups'];
  if (usable.has('auto')) groups.auto = { desc: usable.get('auto')!, ratio: 'auto' };
  // auto只按全局顺序过滤，不让隐藏/无倍率/auto本身加入递归路由。
  const auto: unknown = Object.hasOwn(options, 'AutoGroups') ? JSON.parse(options.AutoGroups) as unknown : ['default'];
  if (!Array.isArray(auto) || !auto.every((group) => typeof group === 'string')) throw new Error('Invalid automatic groups');
  const autoGroups = [...new Set(auto as string[])].filter((group) => selectable.includes(group));
  return { descriptions: Object.fromEntries(usable), groups, selectable, autoGroups, ratios: Object.fromEntries(ratios) };
}
