import { NotImplementedException, ServiceUnavailableException } from '@nestjs/common';
import { matchingModel } from '../pricing/pricing.config.js';
import { modifierBase } from '../request-processing/model-modifiers.js';

/** 默认模型黑名单来自Go global配置；这些真实模型名不能因thinking尾部被折叠。 */
const defaultThinkingModels = ['moonshotai/kimi-k2-thinking', 'kimi-k2-thinking'];
/** 默认effort真实ID来自Go global配置，不能将这些名字当作推理强度别名。 */
const defaultEffortModels = ['gpt-5.1-codex-max', 'qwen-image-edit-max', 'qwen-max', 'stable-diffusion-3-medium', 'yi-medium'];
/** 来源允许的legacy尾部，按Go顺序首次命中，model pin本身不使用该归一。 */
const effortTails = ['-max', '-xhigh', '-high', '-medium', '-low', '-minimal', '-none'];

/** @param options 解密Go配置。 @param name 数组设置键。 @param fallback 未保存时的来源缺省。 @returns 字符串数组；损坏配置拒绝计算。 */
function names(options: Record<string, string>, name: string, fallback: string[]): string[] {
  // value只来自服务端设置，不能将非法JSON/类型降级为更宽权限。
  let value: unknown;
  try { value = Object.hasOwn(options, name) ? JSON.parse(options[name]) as unknown : fallback; } catch { throw new ServiceUnavailableException('Model matching settings are invalid'); }
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) throw new ServiceUnavailableException('Model matching settings are invalid');
  return value as string[];
}
/** @param options 解密Go配置。 @param name boolean设置键。 @param fallback 来源缺省。 @returns Go strconv.ParseBool语义；非法值拒绝。 */
function flag(options: Record<string, string>, name: string, fallback: boolean): boolean {
  // value是Go扁平设置字符串，不把任意非空串强制转true。
  const value = options[name];
  if (value === undefined) return fallback;
  if (['1', 't', 'T', 'TRUE', 'true', 'True'].includes(value)) return true;
  if (['0', 'f', 'F', 'FALSE', 'false', 'False'].includes(value)) return false;
  throw new ServiceUnavailableException('Model matching settings are invalid');
}
/** @param model 当前名称。 @param entries 原版thinking黑名单。 @returns exact保留；未装配的RE2组合明确501，不能在Node运行无界用户正则。 */
function preserveThinking(model: string, entries: string[]): boolean {
  // target仅用于原版TrimSpace匹配，返回的模型名仍保留原始字节。
  const target = model.trim();
  // normalized复现Go对每个黑名单条目的TrimSpace；只接受字面名或明确拒绝RE2。
  const normalized = entries.map((entry) => entry.trim());
  if (normalized.some((entry) => !entry.startsWith('re:') && entry === target)) return true;
  if (normalized.some((entry) => entry.startsWith('re:'))) throw new NotImplementedException('Custom model blacklist regular expressions require the bounded Go-compatible matcher');
  return false;
}
/**
 * 复现Go RoutingMatchModelName用于项目模型限制的fallback；不改变出站路由或精确pin。
 * @param model 渠道提供的公开模型名。
 * @param options 同一Go配置快照，含来源黑名单和thinking-adapter开关。
 * @returns 显式修饰符/受支持legacy别名剥离后，再做Go有限价格通配符归一。
 */
export function projectRoutingModel(model: string, options: Record<string, string>): string {
  // blacklist完整名优先，随后才剥@修饰符，再检查基础名；顺序与Go BaseModelName一致。
  const blacklist = names(options, 'global.thinking_model_blacklist', defaultThinkingModels);
  if (preserveThinking(model, blacklist)) return matchingModel(model);
  // base剥离已验证的显式@修饰符，保留未识别尾部为不透明模型ID。
  const base = modifierBase(model);
  if (preserveThinking(base, blacklist)) return matchingModel(base);
  // slash分离namespace；prefix保持前缀，bare仅识别最后路径段；legacy累计可剥离尾部。
  const slash = base.lastIndexOf('/');
  const prefix = base.slice(0, slash + 1);
  const bare = base.slice(slash + 1);
  let legacy = bare;
  // provider只有Claude/Gemini使用thinking开关，其他家族只做有限effort识别。
  const provider = bare.startsWith('claude-') ? 'claude' : bare.startsWith('gemini-') ? 'gemini' : undefined;
  if (provider) {
    if (!flag(options, `${provider}.thinking_adapter_enabled`, provider === 'claude')) return matchingModel(base);
    // marker从最后一个thinking-budget分隔点读取来源64位整数，不接受任意模糊尾部。
    const marker = bare.lastIndexOf('-thinking-');
    if (marker >= 0) {
      // Go Atoi按64位宿主界限读取，可有符号；非法/溢出别名保持原名由转换层处理。
      const rawBudget = bare.slice(marker + '-thinking-'.length);
      if (!/^[+-]?\d+$/u.test(rawBudget)) return matchingModel(base);
      // budget仅检查Go Atoi宿主范围；不在鉴权层执行模型预算转换。
      const budget = BigInt(rawBudget);
      if (budget < -(2n ** 63n) || budget > 2n ** 63n - 1n) return matchingModel(base);
      legacy = bare.slice(0, marker);
    } else if (bare.endsWith('-nothinking')) legacy = bare.slice(0, -'-nothinking'.length);
    else if (bare.endsWith('-thinking')) legacy = bare.slice(0, -'-thinking'.length);
    else { const tail = effortTails.find((suffix) => bare.endsWith(suffix)); if (tail) legacy = bare.slice(0, -tail.length); }
    if (!new RegExp(`^${provider}-[a-z0-9][a-z0-9._-]*$`, 'u').test(legacy)) return matchingModel(base);
  } else {
    // preserved是真实模型ID豁免；tail/candidate仅用于Go允许的GPT/o系列effort别名。
    const preserved = names(options, 'global.effort_tail_model_ids', defaultEffortModels).some((entry) => entry.trim() === bare);
    const tail = effortTails.find((suffix) => bare.endsWith(suffix));
    if (!preserved && tail) {
      const candidate = bare.slice(0, -tail.length);
      if (/^(?:gpt-[a-z0-9][a-z0-9._-]*|o[1-9][a-z0-9._-]*)$/u.test(candidate)) legacy = candidate;
    }
  }
  return matchingModel(prefix + legacy);
}

/** @param model 启用渠道模型。 @param enabled 是否启用模型限制。 @param csv 来源CSV原样分割，不私自删除空白。 @param options 同一Go配置。 @returns exact或RoutingMatch fallback命中时true；未启用限制始终true。 */
export function projectModelAllowed(model: string, enabled: boolean, csv: string, options: Record<string, string>): boolean {
  if (!enabled) return true;
  // limits沿用来源CSV精确集合；列表只增加routing fallback，不能泛化成任意glob。
  const limits = new Set(csv.split(','));
  return limits.has(model) || limits.has(projectRoutingModel(model, options));
}

/** @param model 新推理的确切模型。 @param enabled 是否启用限制。 @param csv 来源CSV。 @param options 固定非秘密模型归一设置。 @returns Go TokenModelLimitAllows的exact/有限通配/routing匹配结果，不包含default_model pin检查。 */
export function tokenModelAllowed(model: string, enabled: boolean, csv: string, options: Record<string, string>): boolean {
  if (!enabled) return true;
  // limits仍是同一集合，但推理中Go额外检查FormatMatchingModelName后再routing。
  const limits = new Set(csv.split(','));
  return limits.has(model) || limits.has(matchingModel(model)) || limits.has(projectRoutingModel(model, options));
}

/**
 * 固定后续任务decoder授权需要的非秘密模型归一设置，绝不携带SMTP/认证等整份站点配置。
 * @param options 已在服务端解密的Go选项。
 * @returns 仅四个已存在的模型策略字段，缺省值由纯matcher按Go处理。
 */
export function modelMatchOptions(options: Record<string, string>): Record<string, string> {
  // keys是固定白名单，不能由客户端或插件增加任意站点配置键。
  const keys = ['global.thinking_model_blacklist', 'global.effort_tail_model_ids', 'claude.thinking_adapter_enabled', 'gemini.thinking_adapter_enabled'];
  return Object.fromEntries(keys.filter((key) => Object.hasOwn(options, key)).map((key) => [key, options[key]]));
}
