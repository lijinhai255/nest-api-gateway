import { BadRequestException } from '@nestjs/common';
import { integer, object, string, unsupported, type Input } from '../../common/input.js';
import type { SecretsService } from '../../common/secrets.service.js';
import { validateBaseUrl } from '../providers/provider.service.js';
import { protocolBaseUrl, validateParameterOverrides } from '../providers/provider.options.js';

/** 与Go渠道常量一致的默认host；协议适配器负责补上各自API路径。 */
export const channelBaseUrls: Record<number, string> = { 1: 'https://api.openai.com', 24: 'https://generativelanguage.googleapis.com', 26: 'https://open.bigmodel.cn', 45: 'https://ark.cn-beijing.volces.com' };

/**
 * 解析前端JSON字符串，空值表示空对象；从不保存原始HTTP正文。
 * @param value 已登录管理员提交的JSON配置字段。
 * @returns 可继续逐字段校验的对象。
 * @throws BadRequestException 输入不是有界JSON对象时拒绝。
 */
export function channelJson(value: unknown): Input {
  if (value === undefined || value === null || value === '') return {};
  if (typeof value !== 'string' || value.length > 32_768) throw new BadRequestException('Invalid channel JSON configuration');
  try { return object(JSON.parse(value)); } catch { throw new BadRequestException('Invalid channel JSON configuration'); }
}

/**
 * 判断可选字段是否启用实际行为；空数组/对象/文本和false/0是默认关闭。
 * @param value 来自前端或渠道配置的可选值。
 * @returns true表示非空配置需求，需要实际支持或明确拒绝。
 */
export function channelConfigured(value: unknown): boolean {
  return !(value === undefined || value === null || value === '' || value === false || value === 0 || Array.isArray(value) && value.length === 0 || typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0);
}

/**
 * 读取CSV配置，保留大小写并按第一次出现顺序去重。
 * @param value 前端models/group等CSV字段。
 * @param field 报错字段名。
 * @param maximum 最多允许多少个唯一值。
 * @returns 非空、单行、最长256字符的ID列表。
 */
export function channelCsv(value: unknown, field: string, maximum = 1000): string[] {
  const values = [...new Set(string({ [field]: value }, field, undefined, 32768).split(',').map(entry => entry.trim()))];
  if (values.length > maximum || values.some(entry => !entry || entry.length > 256 || /[\r\n]/u.test(entry))) throw new BadRequestException(`Invalid channel ${field}`);
  return values;
}

/**
 * 从内部记录取出可编辑字段，JSON对象转换成前端字符串而不带入密钥或健康统计。
 * @param row 数据库渠道行。
 * @returns 可与部分更新合并后重新校验的白名单输入。
 */
export function editableChannel(row: Record<string, unknown>): Input {
  // payload 只取已经保存的非凭证配置；历史统计由调用方合并时单独保留。
  const payload = object(row.payload ?? {});
  return { type: Number(row.type), name: row.name, status: Number(row.status), base_url: row.base_url, models: (row.models as string[]).join(','), group: (row.group_names as string[]).join(','),
    priority: row.priority === null ? null : Number(row.priority), weight: payload.weight,
    setting: JSON.stringify(payload.setting ?? {}), settings: JSON.stringify(payload.settings ?? {}), param_override: JSON.stringify(payload.param_override ?? {}), header_override: JSON.stringify(payload.header_override ?? {}), status_code_mapping: JSON.stringify(payload.status_code_mapping ?? {}),
    openai_organization: payload.openai_organization, model_mapping: JSON.stringify(payload.model_mapping ?? {}), test_model: payload.test_model, tag: payload.tag, remark: payload.remark, auto_ban: payload.auto_ban };
}

/**
 * 校验目前真正会执行的设置，以及可以安全保留的关闭/历史元数据。
 * @param setting 系统提示词和网络/格式等当前设置。
 * @param settings 其他厂商设置或上游模型检查历史。
 * @param type 已选择的Go厂商类型，思考内容转换目前仅原生Gemini实现。
 * @returns 校验成功后完成；没有执行能力的非空需求不能静默接受。
 */
export function settingsSupported(setting: Input, settings: Input, type: number): void {
  for (const [name, value] of Object.entries(setting)) {
    // Go绑定ID必须唯一；1000/128沿用本站实例列表/ID资源边界，不改变数组顺序或trim真实ID。
    if (name === 'request_plugins') { if (value === null || value === undefined) continue; if (!Array.isArray(value) || value.length > 1000 || value.some(id => typeof id !== 'string' || !id || id.length > 128) || new Set(value).size !== value.length) throw new BadRequestException('Invalid request plugin instance bindings'); continue; }
    if (name === 'system_prompt') { string({ system_prompt: value }, 'system_prompt', '', 4096); continue; }
    if (name === 'system_prompt_override' || name === 'thinking_to_content') {
      if (typeof value !== 'boolean') throw new BadRequestException('Invalid channel setting');
      if (name === 'thinking_to_content' && value && type !== 24) unsupported('Thinking-to-content conversion is currently supported only for native Gemini');
      continue;
    }
    if (channelConfigured(value)) unsupported(`Channel setting ${name} is not supported`);
  }
  for (const [name, value] of Object.entries(settings)) {
    // 上游检查历史属于已发生事实，不会因为保存这些字段而启动检查/同步任务。
    if (['upstream_model_update_last_check_time', 'upstream_model_update_last_detected_models', 'upstream_model_update_ignored_models'].includes(name)) continue;
    if (channelConfigured(value)) unsupported(`Channel setting ${name} is not supported`);
  }
}

/**
 * 构造可落库的渠道配置，凭证只进入加密列，metadata只取白名单字段。
 * @param input 创建/更新表单；更新调用前已与旧可编辑配置合并。
 * @param secrets 服务端加密服务。
 * @param existingKey 更新时保留的原密文，创建省略后密钥必填。
 * @param preserveAutomaticStatus 更新不提交status时允许保留Go自动禁用3。
 * @returns 规范化列与非凭证payload，可直接交给参数化SQL。
 * @throws BadRequestException 非法输入；NotImplementedException 未实现的非空能力。
 */
export function parseChannelInput(input: Input, secrets: SecretsService, existingKey?: string, preserveAutomaticStatus = false) {
  // type/name/group来自前端，但只有明确提供适配器的四个类型能够保存并调用。
  const type = integer(input.type, 1, 1, 1000);
  if (!Object.hasOwn(channelBaseUrls, type)) unsupported('This channel provider type is not supported');
  const models = channelCsv(input.models, 'models');
  const groups = channelCsv(input.group ?? 'default', 'group', 100);
  if (groups.some(group => !/^[A-Za-z0-9_.-]+$/u.test(group))) throw new BadRequestException('Invalid channel group');
  // allowed 仅覆盖当前支持或可校验为关闭的前端字段；未知非空字段不进入payload。
  const allowed = new Set(['id', 'type', 'name', 'status', 'base_url', 'key', 'models', 'group', 'priority', 'weight', 'model_mapping', 'test_model', 'tag', 'remark', 'auto_ban', 'setting', 'settings', 'other', 'other_info', 'openai_organization', 'status_code_mapping', 'param_override', 'header_override', 'max_input_tokens']);
  for (const [field, value] of Object.entries(input)) if (!allowed.has(field) && channelConfigured(value)) unsupported(`Channel option ${field} is not supported`);
  for (const field of ['other', 'other_info', 'max_input_tokens']) if (channelConfigured(input[field])) unsupported(`Channel option ${field} is not supported`);
  // setting/settings完整保留已校验的关闭值与历史元数据，避免导入后编辑时丢字段。
  const setting = channelJson(input.setting);
  const settings = channelJson(input.settings);
  settingsSupported(setting, settings, type);
  const mapping = channelJson(input.model_mapping);
  for (const [name, value] of Object.entries(mapping)) if (!name.trim() || name.length > 256 || ['__proto__', 'constructor', 'prototype'].includes(name) || typeof value !== 'string' || !value.trim() || value.length > 256) throw new BadRequestException('Invalid channel model mapping');
  const parameterOverrides = channelJson(input.param_override);
  validateParameterOverrides(parameterOverrides, type);
  const headerOverrides = channelJson(input.header_override);
  const statusMapping = channelJson(input.status_code_mapping);
  if (Object.keys(headerOverrides).length) unsupported('Channel header overrides are not supported');
  if (Object.keys(statusMapping).length) unsupported('Channel status code mapping is not supported');
  // baseUrl空值使用Go官方host；每次保存仍检查部署者配置的精确主机白名单。
  let baseUrl: string;
  try {
    baseUrl = (string({ base_url: input.base_url ?? '' }, 'base_url', '', 2048) || channelBaseUrls[type]!).replace(/\/+$/u, '');
    validateBaseUrl(protocolBaseUrl({ type, base_url: baseUrl, key: '' }));
  }
  catch { throw new BadRequestException('Invalid channel base URL or host not allowed'); }
  const key = string({ key: input.key ?? '' }, 'key', '', 16384);
  if (/[\r\n]/u.test(key)) unsupported('Multi-key channels are not supported');
  if ((!key.trim() || key === '********') && !existingKey) throw new BadRequestException('Channel key is required');
  return {
    type, name: string(input, 'name', undefined, 128), status: input.status === 0 ? 2 : integer(input.status, 1, 1, preserveAutomaticStatus ? 3 : 2), base_url: baseUrl, models, group_names: groups,
    priority: input.priority === null ? null : integer(input.priority, 0, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER),
    key_ciphertext: !key.trim() || key === '********' ? existingKey! : secrets.encrypt(key),
    payload: { setting, settings, model_mapping: mapping, status_code_mapping: statusMapping, param_override: parameterOverrides, header_override: headerOverrides,
      weight: integer(input.weight ?? undefined, 0, 0, 1_000_000_000), auto_ban: integer(input.auto_ban ?? undefined, 1, 0, 1),
      openai_organization: string({ value: input.openai_organization ?? '' }, 'value', '', 128), test_model: string({ value: input.test_model ?? '' }, 'value', '', 256),
      tag: string({ value: input.tag ?? '' }, 'value', '', 128), remark: string({ value: input.remark ?? '' }, 'value', '', 4096),
    },
  };
}
