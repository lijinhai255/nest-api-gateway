import { BadRequestException } from '@nestjs/common';
import { integer, object, string, unsupported, type Input } from '../../common/input.js';

/** 可修改的令牌策略；消费计数和所有者不接受客户端赋值。 */
export interface KeyPolicy {
  /** 用户可见名称，最多 256 字符。 */
  name: string;
  /** 剩余令牌预算，安全非负整数，不增加用户余额。 */
  remain_quota: number;
  /** -1 永久，否则为 Unix 秒到期时间。 */
  expired_time: number;
  /** true 表示不受令牌预算限制，用户余额仍由 Billing 校验。 */
  unlimited_quota: boolean;
  /** true 时每次调用精确匹配 model_limits 中的模型。 */
  model_limits_enabled: boolean;
  /** 去重后的模型 CSV，不支持通配符。 */
  model_limits: string;
  /** 显式分组；按Go当前可用组/倍率授权，root角色不提供绕过。 */
  group: string;
  /** 原始IP白名单文本；空串不限，非法非空规则在认证时不能匹配。 */
  allow_ips?: string;
  /** 更新时可保留/清空来源的模型锁定；新增/改变非空需完整可计费模型校验，仍明确501。 */
  default_model?: string;
  /** 更新时可保留来源允许查询用户额度的标志，不自动提供该查询接口。 */
  allow_user_quota_query?: boolean;
  /** 只允许 1 启用或 2 禁用；普通更新省略时保持现有状态。 */
  status?: number;
}

/**
 * 拒绝额外字段，防止批量赋值改变 user_id、used_quota 或凭证存储。
 * @param input 外部 JSON 输入。
 * @param allowed 当前操作可写字段白名单。
 * @returns 已验证普通对象。
 */
export function fields(input: unknown, allowed: string[]): Input {
  const body = object(input);
  if (Object.keys(body).some((key) => !allowed.includes(key))) throw new BadRequestException('Unexpected or read-only token field');
  return body;
}

/**
 * 读取严格布尔值；不把字符串 false 当作 true。
 * @param body 请求对象。
 * @param name 布尔字段名。
 * @returns 缺失时 false，否则返回原布尔值。
 */
function boolean(body: Input, name: string): boolean {
  const value = body[name] ?? false;
  if (typeof value !== 'boolean' || body[name] === null) throw new BadRequestException(`Invalid ${name}`);
  return value;
}

/**
 * 验证前端完整策略表单，未实现的安全限制明确返回 501。
 * @param input 新增或修改表单。
 * @param updating true 允许携带 id，id 本身由控制器验证。
 * @returns 可安全写入数据库的策略白名单。
 */
export function keyPolicy(input: unknown, updating = false): KeyPolicy {
  const body = fields(input, ['name', 'remain_quota', 'expired_time', 'unlimited_quota', 'group', 'auto_groups', 'cross_group_retry', 'default_model', 'model_limits_enabled', 'model_limits', 'allow_ips', 'allow_user_quota_query', 'status', ...(updating ? ['id'] : [])]);
  const name = string(body, 'name').trim();
  const group = string(body, 'group', 'default', 64);
  if (!group || /[\u0000-\u001f]/u.test(group)) throw new BadRequestException('Invalid group');
  const allowIPs = string(body, 'allow_ips', '', 8192);
  const defaultModel = string(body, 'default_model', '', 256);
  const autoGroups = body.auto_groups;
  if (autoGroups !== undefined && autoGroups !== null && (!Array.isArray(autoGroups) || autoGroups.some((item) => typeof item !== 'string'))) throw new BadRequestException('Invalid auto_groups');
  if (group === 'auto') unsupported('Automatic group routing is not implemented');
  if (Array.isArray(autoGroups) && autoGroups.length) unsupported('Explicit automatic groups are not implemented');
  if (boolean(body, 'cross_group_retry')) unsupported('Cross-group retries are not implemented');
  if (defaultModel !== '' && !updating) unsupported('Default model selection is not implemented');
  if (boolean(body, 'allow_user_quota_query') && !updating) unsupported('User quota queries through API keys are not implemented');
  const modelLimitsEnabled = boolean(body, 'model_limits_enabled');
  const models = [...new Set(string(body, 'model_limits', '', 65536).split(',').map((model) => model.trim()).filter(Boolean))];
  if (models.length > 256 || models.some((model) => model.length > 256)) throw new BadRequestException('Invalid model_limits');
  if (modelLimitsEnabled && !models.length) throw new BadRequestException('Enabled model limits must name at least one model');
  return { name, group, allow_ips: allowIPs, ...(updating && body.default_model !== undefined ? { default_model: defaultModel } : {}), ...(updating && body.allow_user_quota_query !== undefined ? { allow_user_quota_query: boolean(body, 'allow_user_quota_query') } : {}), remain_quota: integer(body.remain_quota), expired_time: integer(body.expired_time, -1, -1), unlimited_quota: boolean(body, 'unlimited_quota'), model_limits_enabled: modelLimitsEnabled, model_limits: models.join(','), status: updating && body.status === undefined ? undefined : integer(body.status, 1, 1, 2) };
}

/**
 * 验证批量对象 ID；最多 100 项，重复、空数组和非整数均拒绝。
 * @param input 仅包含 ids 的外部对象。
 * @returns 不重复的正整数 ID。
 */
export function batchIDs(input: unknown): number[] {
  const body = fields(input, ['ids']);
  if (!Array.isArray(body.ids) || body.ids.length < 1 || body.ids.length > 100) throw new BadRequestException('Expected 1 to 100 token ids');
  const ids = body.ids.map((value) => integer(value, 0, 1));
  if (new Set(ids).size !== ids.length) throw new BadRequestException('Duplicate token ids');
  return ids;
}
