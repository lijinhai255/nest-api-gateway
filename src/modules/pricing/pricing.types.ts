/** 前端模型价格字段；缺失继承原版默认，显式0表示免费。 */
export const PRICING_KEYS = ['ModelPrice','ModelRatio','CompletionRatio','CacheRatio','CreateCacheRatio','ImageRatio','AudioRatio','AudioCompletionRatio','billing_setting.billing_mode','billing_setting.billing_expr','billing_setting.plugin_billing_expr'] as const;
/** 价格编辑器允许的字段名。 */
export type PricingKey = typeof PRICING_KEYS[number];
/** 完整模型草稿；保存时替换此模型全部配置。 */
export type PricingValues = Partial<Record<PricingKey, number | string | Record<string,string>>>;
/** 从OpenAI兼容响应提取的原始用量，额外分类用于精确扣费与对账。 */
export interface PricingUsage {
  /** 输入/输出/总token由上游实报；总量省略时按前两项求和。 */
  prompt_tokens: number; completion_tokens: number; total_tokens?: number;
  /** 输入细分；不存在的分类代表上游未使用该分类，不替代缺失的总用量。 */
  prompt_tokens_details?: { text_tokens?:number; cached_tokens?: number; cache_creation_tokens?: number; cached_creation_tokens?:number; cache_write_tokens?:number; cache_creation_input_tokens?:number; cache_write_tokens_details?:{ttl_30m_tokens?:number;ttl_12h_tokens?:number}; cache_creation_tokens_12h?: number; image_tokens?: number; audio_tokens?: number; cached_tokens_details?: {text_tokens?:number;image_tokens?:number;audio_tokens?:number} };
  /** 输出分类；reasoning包含在completion中，不另行重复收费。 */
  completion_tokens_details?: {text_tokens?:number;accepted_prediction_tokens?:number;rejected_prediction_tokens?:number;reasoning_tokens?:number;image_tokens?:number;audio_tokens?:number};
  /** Anthropic输入不包含缓存，此处保存原生缓存读写计数。 */
  cache_read_input_tokens?: number; cache_creation_input_tokens?: number;
  /** Go标准化后的Claude TTL别名，与原生cache_creation分类二选一读取。 */
  claude_cache_creation_5_m_tokens?:number;claude_cache_creation_1_h_tokens?:number;
  /** Anthropic写缓存TTL的真实分类；未分配余量按5分钟计价。 */
  cache_creation?: {ephemeral_5m_input_tokens?:number;ephemeral_1h_input_tokens?:number};
  /** 省略为OpenAI总量语义；anthropic表示输入总量排除缓存。 */
  usage_semantic?: 'openai'|'anthropic';
}
/** 仅由服务端价格快照冻结的准入政策，不能把零预算视作免费。 */
export interface PriceAdmission {
  /** legacy仅用于早期整数价预览兼容，Go价格必须显式go。 */ source:'go'|'legacy';
  /** Go默认true，即使费用零也检查正钱包。 */ freeModelPreConsume:boolean;
  /** Go真实FreeModel分支；表达式仅groupRatio零可成为true。 */ freeModel:boolean;
  /** true要求钱包严格大于0，false仅真实FreeModel或legacy。 */ requirePositiveWallet:boolean;
}
/** 一次请求的不可变计价快照；只保存必要计价事实，不保存完整提示词/请求头。 */
export interface PriceSnapshot {
  /** 快照协议版本与对外模型名，用于账本反序列化。 */
  schema: 1; model: string;
  /** 新请求冻结免费准入；旧账本无字段不影响既有结算。 */ admission?:PriceAdmission;
  /** 文本省略等同text；异步任务必须显式task，避免混用不同用量尺度。 */
  kind?:'text'|'task';
  /** 实际路由组与用户所属组；组倍率在预留时冻结。 */
  group: string; userGroup: string;
  /** ratio为Go倍率，fixed为按次，expression为安全表达式，legacy为旧预览整数价。 */
  mode: 'ratio'|'fixed'|'expression'|'legacy';
  /** 草稿CAS摘要；各倍率使用十进制字符串避免乘法浮点误差。 */
  configuredVersion: string; modelRatio: string; completionRatio: string; cacheRatio: string; createCacheRatio: string; imageRatio: string; audioRatio: string; audioCompletionRatio: string; groupRatio: string;
  /** 按次美元价，仅fixed有效；表达式由quote绑定请求/时间上下文后入账。 */
  modelPrice?: string; expression?: string;
  /** 仅quote生成的服务端快照为true，允许绑定后的安全常量请求倍率；配置草稿不能设置。 */
  expressionBound?:boolean;
  /** 旧预览单价仅legacy有效，不用于导入的Go价格回退。 */
  legacyInputRate?: number; legacyOutputRate?: number;
}
/** Relay传入的已转换请求上界；必须覆盖渠道注入的服务端提示词。 */
export interface QuoteInput {
  /** 输入token上界与最大输出token，非负整数。 */
  promptTokens:number; maxOutputTokens:number;
  /** 表达式读取的请求与当前时刻，省略时不可求相应上下文。 */
  request?: {body?:unknown;headers?:Record<string,string>}; now?:Date;
}
/** 编辑器解析后的可展示价格及来源配置。 */
export interface PricingDescription {
  /** 配置CAS摘要、保存草稿、引擎有效值、缓存TTL展示及附加规则。 */
  version:string; configured:PricingValues; effective:PricingValues; cache_write_mode:'none'|'standard'|'claude_ttl'|'openai_ttl'; billing_details:Record<string,unknown>;
}
