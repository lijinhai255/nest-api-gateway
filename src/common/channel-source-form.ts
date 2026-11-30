import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';

/** Go敏感分类需要原字符串的七项白名单；不包含渠道凭证或完整请求。 */
export const CHANNEL_SOURCE_FIELDS = Object.freeze(['base_url', 'openai_organization', 'header_override', 'param_override', 'setting', 'other', 'settings'] as const);
/** 已分类的原字段名，不能由调用者扩展。 */
export type ChannelSourceField = typeof CHANNEL_SOURCE_FIELDS[number];
/** Go指针字段允许NULL；other/settings为不可空string。 */
export type ChannelPointerField = Exclude<ChannelSourceField, 'other' | 'settings'>;
/** 指针与值字段保持Go原类型，不能以默认空串替代指针NULL。 */
export type SourceRaw<F extends ChannelSourceField> = F extends ChannelPointerField ? string | null : string;
/** own-key表示存在；value:null不等于省略该字段。 */
export type SourcePatch = Readonly<Partial<{ [F in ChannelSourceField]: Readonly<{ value: SourceRaw<F> }> }>>;
/** 只有已验证的实际持久化结果才能作为编码输入，不能直接使用HTTP patch。 */
export type KnownSourceValues = SourcePatch;
/** 密文绑定真实渠道身份；显示名、key及运行统计不属于身份。 */
export interface ChannelSourceIdentity {
  /** 数据库生成的正安全整数主键。 */ readonly channelId: number;
  /** 数据库真实创建Unix秒；复制渠道必须使用新行的时点。 */ readonly createdTime: number;
}
/** 功能层的窄行投影，不能传公开serializer替代内部配置。 */
export interface ChannelSourceRow {
  /** 实际保存的URL，不补前端默认值。 */ readonly base_url: string;
  /** 仅从中显式挑选七字段对应配置。 */ readonly payload: Readonly<Record<string, unknown>>;
}
/** 七项canonical运行配置仅用于检测漂移，不用于原字符串比较。 */
export interface ChannelSourceProjection {
  /** 内部真实URL列。 */ readonly base_url: string;
  /** 现有组织配置，缺省为空字符串。 */ readonly openai_organization: string;
  /** 现有header配置，缺省为空对象。 */ readonly header_override: Readonly<Record<string, unknown>>;
  /** 现有参数配置，缺省为空对象。 */ readonly param_override: Readonly<Record<string, unknown>>;
  /** 现有渠道设置，缺省为空对象。 */ readonly setting: Readonly<Record<string, unknown>>;
  /** 现有other值，缺省为空字符串。 */ readonly other: string;
  /** 现有其它设置，缺省为空对象。 */ readonly settings: Readonly<Record<string, unknown>>;
}
/** 只需服务端加解密，不持有数据库或身份服务依赖。 */
export interface ChannelFormCipher {
  /** 使用部署主密钥认证加密明文。 */ encrypt(plaintext: string): string;
  /** 密文校验失败必须抛错，不回退明文。 */ decrypt(ciphertext: string): string;
}
/** NULL列是absent；合法元数据对应配置变更才是projection_changed。 */
export type SourceKnowledge<F extends ChannelSourceField> = Readonly<{ state: 'known'; value: SourceRaw<F> }> | Readonly<{ state: 'unknown'; reason: 'absent' | 'projection_changed' }>;
/** 每字段独立可信，某项漂移不影响其它项。 */
export type ChannelSourceKnowledge = Readonly<{ [F in ChannelSourceField]: SourceKnowledge<F> }>;
/** 字符串边界与现有channelJson一致；总明文另限1MiB。 */
const MAX_RAW_LENGTH = 32_768;
/** 合法JSON与密文明文的资源边界，单位字节。 */
const MAX_BYTES = 1_048_576;
/** 配置对象最大递归层数，避免循环或深栈耗尽。 */
const MAX_DEPTH = 32;
/** 元数据内部字段，raw可能敏感，仅加密后保存。 */
type EnvelopeField = { raw: string | null; projectionFingerprint: string };
/** 内部信封不对控制器DTO导出。 */
type Envelope = { kind: 'channel-source-form'; version: 1; identity: ChannelSourceIdentity; fields: Partial<Record<ChannelSourceField, EnvelopeField>> };

/** @returns 固定配置故障；不附带原异常、URL、密文或明文。 */
function unavailable(): never { throw new ServiceUnavailableException('Channel source form is unavailable'); }
/** @returns 固定400输入错误；不暴露具体字段值。 */
function invalidInput(): never { throw new BadRequestException('Invalid channel source form input'); }
/** @param value 内部或请求对象。 @returns 无getter、自定义原型或symbol的普通对象与否。 */
function plain(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  // prototype与descriptor只检验结构，不调用不可信getter。
  const prototype = Object.getPrototypeOf(value);
  return (prototype === Object.prototype || prototype === null) && Reflect.ownKeys(value).every(key => typeof key === 'string' && Object.hasOwn(Object.getOwnPropertyDescriptor(value, key)!, 'value'));
}
/** @param field 受控白名单字段。 @returns Go是否使用nullable指针。 */
function pointer(field: ChannelSourceField): boolean { return field !== 'other' && field !== 'settings'; }
/** @param value 运行期字段名。 @returns 是否为七字段之一。 */
function sourceField(value: string): value is ChannelSourceField { return (CHANNEL_SOURCE_FIELDS as readonly string[]).includes(value); }
/** @param value 已存/解码的raw。 @param field 对应Go字段。 @returns 原类型是否有效且有界。 */
function rawValid(value: unknown, field: ChannelSourceField): value is string | null { return value === null ? pointer(field) : typeof value === 'string' && value.length <= MAX_RAW_LENGTH && !/[\uD800-\uDFFF]/u.test(value); }
/** @param value SecretsService密文。 @returns 完整v1认证密文格式是否有效，不能忽略尾段或非hex字符。 */
function cipherValid(value: unknown): value is string {
  // 四段固定为版本/96位nonce/128位tag/偶数长度hex密文；新版本须显式实现。
  return typeof value === 'string' && value.length <= MAX_BYTES * 2 + 256 && /^v1:[a-f0-9]{24}:[a-f0-9]{32}:(?:[a-f0-9]{2})+$/u.test(value);
}
/** @param value 服务内部候选patch。 @returns 已验证的独立冻结白名单。 @throws 固定配置错误。 */
function checkedPatch(value: unknown): SourcePatch {
  if (!plain(value)) unavailable();
  // entries只含value包装；不复制未知字段或原请求。
  const entries: [string, Readonly<{ value: string | null }>][] = [];
  for (const field of Object.keys(value)) {
    // fact是某一项的存在性包装，不允许附加secret属性。
    const fact = value[field];
    if (!sourceField(field) || !plain(fact) || Object.keys(fact).length !== 1 || !Object.hasOwn(fact, 'value') || !rawValid(fact.value, field)) unavailable();
    entries.push([field, Object.freeze({ value: fact.value })]);
  }
  return Object.freeze(Object.fromEntries(entries)) as SourcePatch;
}
/** @param identity 服务端真实行身份。 @returns 已复制身份。 @throws 非安全整数或错误结构时固定失败。 */
function checkedIdentity(identity: ChannelSourceIdentity): ChannelSourceIdentity {
  if (!plain(identity) || Object.keys(identity).sort().join(',') !== 'channelId,createdTime' || !Number.isSafeInteger(identity.channelId) || identity.channelId < 1 || !Number.isSafeInteger(identity.createdTime) || identity.createdTime < 0) unavailable();
  return Object.freeze({ channelId: identity.channelId, createdTime: identity.createdTime });
}
/** @param value 配置JSON。 @param depth 当前嵌套层。 @returns 独立冻结JSON；不会读取getter。 @throws 非JSON或过深配置时固定失败。 */
function cloneJson(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) unavailable();
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'string') { if (value.length > MAX_RAW_LENGTH) unavailable(); return value; }
  if (typeof value === 'number') { if (!Number.isFinite(value)) unavailable(); return value; }
  if (Array.isArray(value)) {
    // JSON数组不能有稀疏空位、getter、附加属性或自定义原型。
    if (Object.getPrototypeOf(value) !== Array.prototype || value.length > MAX_RAW_LENGTH || Reflect.ownKeys(value).length !== value.length + 1) unavailable();
    for (let index = 0; index < value.length; index++) if (!Object.hasOwn(Object.getOwnPropertyDescriptor(value, String(index)) ?? {}, 'value')) unavailable();
    return Object.freeze(value.map(entry => cloneJson(entry, depth + 1)));
  }
  if (!plain(value)) unavailable();
  return Object.freeze(Object.fromEntries(Object.keys(value).map(key => [key, cloneJson(value[key], depth + 1)])));
}
/** @param value 已克隆JSON。 @returns 类型明确且对象键序稳定的编码；数组顺序保留。 */
function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `['array',${value.map(stableJson).join(',')}]`;
  // 字段名以JSON转义编码，避免__proto__/constructor或分隔符碰撞。
  return `['object',${Object.keys(value).sort().map(key => `[${JSON.stringify(key)},${stableJson((value as Record<string, unknown>)[key])}]`).join(',')}]`;
}
/** @param field 字段名。 @param projection 七项候选投影。 @returns 有界指纹前像。 */
function projectionEncoding(field: ChannelSourceField, projection: ChannelSourceProjection): string {
  if (!sourceField(field) || !plain(projection)) unavailable();
  // selected是该字段唯一依赖，非敏感统计不能使其失效。
  const selected = cloneJson(projection[field]);
  if (['base_url', 'openai_organization', 'other'].includes(field) ? typeof selected !== 'string' : !plain(selected)) unavailable();
  // encoded将字段名/version与值域分离；不包含raw或其它行字段。
  const encoded = `channel-source-projection:v1:${field}:${stableJson(selected)}`;
  if (Buffer.byteLength(encoded) > MAX_BYTES) unavailable();
  return encoded;
}

/** @param input 冻结前的HTTP表单。 @returns own字段的Go解码值；不保存原body。 @throws 非string/null或超限字段400。 */
export function captureChannelSourcePatch(input: Readonly<Record<string, unknown>>): SourcePatch {
  if (!plain(input)) invalidInput();
  // entries只从固定白名单读取，key即使存在也不会进入返回值。
  const entries: [string, Readonly<{ value: string | null }>][] = [];
  for (const field of CHANNEL_SOURCE_FIELDS) {
    if (!Object.hasOwn(input, field)) continue;
    // decoded按Go解码处理非指针null；value把孤立UTF16 surrogate替换为Go的U+FFFD。
    // Unicode模式只匹配孤立半代理，完整非BMP字符及字面量反斜线转义不变。
    const decoded = input[field] === null && !pointer(field) ? '' : input[field];
    const value = typeof decoded === 'string' ? decoded.replace(/[\uD800-\uDFFF]/gu, '\uFFFD') : decoded;
    if (!rawValid(value, field)) invalidInput();
    entries.push([field, Object.freeze({ value })]);
  }
  return Object.freeze(Object.fromEntries(entries)) as SourcePatch;
}
/** @param row 真实锁内行。 @returns 七项独立冻结投影。 @throws 非法canonical配置时固定错误。 */
export function projectChannelSource(row: ChannelSourceRow): ChannelSourceProjection {
  if (!plain(row) || !plain(row.payload)) unavailable();
  // payload只按既有执行默认值取字段；不展开统计或私有密文。
  const payload = row.payload;
  const projected = { base_url: row.base_url, openai_organization: payload.openai_organization ?? '', header_override: payload.header_override ?? {}, param_override: payload.param_override ?? {}, setting: payload.setting ?? {}, other: payload.other ?? '', settings: payload.settings ?? {} } as ChannelSourceProjection;
  for (const field of CHANNEL_SOURCE_FIELDS) projectionEncoding(field, projected);
  return cloneJson(projected) as ChannelSourceProjection;
}
/** @param field 对应字段。 @param projection 当前canonical配置。 @returns 域分离SHA256；仅作漂移检测。 */
export function fingerprintChannelSourceField(field: ChannelSourceField, projection: ChannelSourceProjection): string {
  return createHash('sha256').update(projectionEncoding(field, projection)).digest('hex');
}
/** @param ciphertext 私有列NULL或密文。 @param identity 当前行身份。 @param projection 当前真实配置。 @param cipher 服务端加解密。 @returns 逐字段知识。 @throws 坏密文/身份/版本不降级。 */
export function decodeChannelSourceForm(ciphertext: string | null, identity: ChannelSourceIdentity, projection: ChannelSourceProjection, cipher: ChannelFormCipher): ChannelSourceKnowledge {
  // trustedIdentity先验证；即使legacy空列也不能承认虚构身份。
  const trustedIdentity = checkedIdentity(identity);
  for (const field of CHANNEL_SOURCE_FIELDS) projectionEncoding(field, projection);
  // knowledge通过固定字段构造，外部字段无法进入结果。
  const knowledge = Object.fromEntries(CHANNEL_SOURCE_FIELDS.map(field => [field, Object.freeze({ state: 'unknown', reason: 'absent' })])) as Record<ChannelSourceField, unknown>;
  if (ciphertext === null) return Object.freeze(knowledge) as ChannelSourceKnowledge;
  try {
    if (!cipherValid(ciphertext)) unavailable();
    // plaintext不记录日志；严格JSON.stringify形式同时拒绝重复属性和附加空白。
    const plaintext = cipher.decrypt(ciphertext);
    if (typeof plaintext !== 'string' || Buffer.byteLength(plaintext) > MAX_BYTES) unavailable();
    // envelope只在函数内存中，结构验证后才能访问字段。
    const envelope: unknown = JSON.parse(plaintext);
    if (!plain(envelope) || JSON.stringify(envelope) !== plaintext || Object.keys(envelope).sort().join(',') !== 'fields,identity,kind,version' || envelope.kind !== 'channel-source-form' || envelope.version !== 1 || !plain(envelope.fields)) unavailable();
    // decodedIdentity来自加密内容，必须与真实行匹配。
    const decodedIdentity = checkedIdentity(envelope.identity as ChannelSourceIdentity);
    if (decodedIdentity.channelId !== trustedIdentity.channelId || decodedIdentity.createdTime !== trustedIdentity.createdTime) unavailable();
    for (const field of Object.keys(envelope.fields)) {
      // fact是密文中一项原值与捕获时指纹。
      const fact = envelope.fields[field];
      if (!sourceField(field) || !plain(fact) || Object.keys(fact).sort().join(',') !== 'projectionFingerprint,raw' || !rawValid(fact.raw, field) || typeof fact.projectionFingerprint !== 'string' || !/^[a-f0-9]{64}$/u.test(fact.projectionFingerprint)) unavailable();
      knowledge[field] = fact.projectionFingerprint === fingerprintChannelSourceField(field, projection) ? Object.freeze({ state: 'known', value: fact.raw }) : Object.freeze({ state: 'unknown', reason: 'projection_changed' });
    }
    return Object.freeze(knowledge) as ChannelSourceKnowledge;
  } catch { return unavailable(); }
}
/** @param submitted 原请求解码值。 @returns Go struct Updates真正写入的字段；NULL指针及空scalar省略。 */
export function channelSourceUpdateWrites(submitted: SourcePatch): SourcePatch {
  // checked只含固定字段，筛选不改变classifier使用的原submitted。
  const checked = checkedPatch(submitted);
  return checkedPatch(Object.fromEntries(CHANNEL_SOURCE_FIELDS.filter(field => checked[field] && (pointer(field) ? checked[field]!.value !== null : checked[field]!.value !== '')).map(field => [field, checked[field]])));
}
/** @param expected 计划持久化投影。 @param actual 同事务真实readback。 @returns 全字段相符时无返回。 @throws 任意抑制/改写导致不符时固定错误。 */
function assertStored(expected: ChannelSourceProjection, actual: ChannelSourceProjection): void {
  for (const field of CHANNEL_SOURCE_FIELDS) if (fingerprintChannelSourceField(field, expected) !== fingerprintChannelSourceField(field, actual)) unavailable();
}
/** 更新原值、计划及真实结果，全部仅由可信交易编排传入。 */
export interface ChannelSourceUpdateInput {
  /** 锁内解码并验证漂移后的旧知识。 */ readonly previous: ChannelSourceKnowledge;
  /** 原始submitted，而非合并默认值后的表单。 */ readonly submitted: SourcePatch;
  /** 锁内旧配置。 */ readonly before: ChannelSourceProjection;
  /** 已验证effective patch计划产生的新配置。 */ readonly expectedAfter: ChannelSourceProjection;
  /** 实际SQL之后同client完整readback。 */ readonly storedAfter: ChannelSourceProjection;
}
/** @param input 可信post-write事实。 @returns 可编码的实际raw；unknown不猜。 @throws 写回不符或skip字段被修改。 */
export function resolveChannelSourceUpdate(input: Readonly<ChannelSourceUpdateInput>): KnownSourceValues {
  if (!plain(input)) unavailable();
  assertStored(input.expectedAfter, input.storedAfter);
  // writes是Go会落库的字段；known累积其新raw或未动的可信旧raw。
  const writes = channelSourceUpdateWrites(input.submitted), known: Record<string, { value: string | null }> = {};
  if (!plain(input.previous) || Object.keys(input.previous).sort().join(',') !== [...CHANNEL_SOURCE_FIELDS].sort().join(',')) unavailable();
  for (const field of CHANNEL_SOURCE_FIELDS) {
    // previous字段结构也要校验，禁止把伪造state/null当已知scalar。
    const previous = input.previous[field];
    if (!plain(previous)) unavailable();
    if (previous.state === 'known') {
      if (Object.keys(previous).sort().join(',') !== 'state,value' || !rawValid(previous.value, field)) unavailable();
    } else if (previous.state !== 'unknown' || Object.keys(previous).sort().join(',') !== 'reason,state' || !['absent', 'projection_changed'].includes(previous.reason)) unavailable();
    if (writes[field]) { known[field] = { value: writes[field]!.value }; continue; }
    if (fingerprintChannelSourceField(field, input.before) !== fingerprintChannelSourceField(field, input.expectedAfter)) unavailable();
    if (previous.state === 'known') known[field] = { value: previous.value };
  }
  return checkedPatch(known);
}
/** 创建专用post-write事实，不沿用PUT零值skip规则。 */
export interface ChannelSourceCreateInput {
  /** 新建原始7字段解码值。 */ readonly submitted: SourcePatch;
  /** 已验证新建计划的canonical投影。 */ readonly expectedAfter: ChannelSourceProjection;
  /** 真INSERT/readback得到的canonical投影。 */ readonly storedAfter: ChannelSourceProjection;
}
/** @param input 真实新建结果。 @returns Go真实Create默认对应raw。 @throws 新建结果不符时固定错误。 */
export function resolveChannelSourceCreate(input: Readonly<ChannelSourceCreateInput>): KnownSourceValues {
  if (!plain(input)) unavailable();
  assertStored(input.expectedAfter, input.storedAfter);
  // submitted固定白名单；BaseURL由Go Gorm default:''将nil变成非nil空串，见固定Go golden。
  const submitted = checkedPatch(input.submitted), known: Record<string, { value: string | null }> = {};
  for (const field of CHANNEL_SOURCE_FIELDS) known[field] = { value: submitted[field]?.value ?? (field === 'base_url' || !pointer(field) ? '' : null) };
  return checkedPatch(known);
}
/** @param identity 真实渠道身份。 @param projection 实际存储投影。 @param knownStored 已证明的raw。 @param cipher 服务端cipher。 @returns NULL代表无知识，否则私有密文。 @throws 编码/加密故障固定失败。 */
export function encodeChannelSourceForm(identity: ChannelSourceIdentity, projection: ChannelSourceProjection, knownStored: KnownSourceValues, cipher: ChannelFormCipher): string | null {
  // trustedIdentity/known均严格校验，空知识也不能绕过合法身份检查。
  const trustedIdentity = checkedIdentity(identity), known = checkedPatch(knownStored);
  for (const field of CHANNEL_SOURCE_FIELDS) projectionEncoding(field, projection);
  if (!Object.keys(known).length) return null;
  // envelope只从白名单构造，不展开row或request。
  const envelope: Envelope = { kind: 'channel-source-form', version: 1, identity: trustedIdentity, fields: {} };
  for (const field of CHANNEL_SOURCE_FIELDS) if (known[field]) envelope.fields[field] = { raw: known[field]!.value, projectionFingerprint: fingerprintChannelSourceField(field, projection) };
  // plaintext封装后立即加密；不带入日志或响应。
  const plaintext = JSON.stringify(envelope);
  if (Buffer.byteLength(plaintext) > MAX_BYTES) unavailable();
  try {
    // ciphertext必须确实非空；部署cipher失败不返回伪NULL。
    const ciphertext = cipher.encrypt(plaintext);
    if (!cipherValid(ciphertext)) unavailable();
    return ciphertext;
  } catch { return unavailable(); }
}
/** @param knowledge 当前解码知识。 @param field submitted字段。 @param submitted 原Go值。 @returns unknown或精确raw不同时true。 */
export function channelSourceFieldChanged<F extends ChannelSourceField>(knowledge: ChannelSourceKnowledge, field: F, submitted: SourceRaw<F>): boolean {
  if (!sourceField(field) || !rawValid(submitted, field) || !plain(knowledge)) unavailable();
  // previous只能由decode构造，但仍运行校验以阻止内部错误输入误放行。
  const previous = knowledge[field];
  if (!plain(previous)) unavailable();
  if (previous.state === 'unknown' && Object.keys(previous).sort().join(',') === 'reason,state' && ['absent', 'projection_changed'].includes(previous.reason)) return true;
  if (previous.state !== 'known' || Object.keys(previous).sort().join(',') !== 'state,value' || !rawValid(previous.value, field)) unavailable();
  return previous.value !== submitted;
}
