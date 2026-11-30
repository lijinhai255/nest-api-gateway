import type { PriceSnapshot } from './pricing.types.js';
import type { UsageSchema } from './pricing.plugins.js';

/** 插件计费事实只允许已声明的标量，不能保存请求体、凭证或任意对象。 */
export type TaskFact=number|string|boolean;
/** 宿主校验后的计费事实；数值允许credit等小数。 */
export type TaskUsageFacts=Record<string,TaskFact>;
/** 数值闭区间或Schema枚举子集，必须来自宿主验证，不能接受客户端直接授权的上限。 */
export type TaskFactBound={min:number;max:number}|{values:(string|boolean)[]};
/** 每个u()依赖字段对应的提交前可证明范围。 */
export type TaskUsageBounds=Record<string,TaskFactBound>;
/** 任务宿主提供的服务端规范请求，不接受HTTP请求直接构造这个对象。 */
export interface TaskQuoteInput {
  /** 对外/上游规范模型，mappedModel省略表示未映射。 */model:string;mappedModel?:string;
  /** 实际组与用户所属组，使用同一组授权策略后传入。 */group:string;userGroup:string;
  /** 精确固定的真实插件身份和源码；异步完成不读取新版本。 */pluginKey:string;pluginVersion:string;sourceHash:string;
  /** extractUsage候选事实由Schema再次清洗；不能传诊断字段当乘数。 */facts:Record<string,unknown>;
  /** u()所有引用的显式边界；legacy固定价无需传。 */bounds?:TaskUsageBounds;
  /** 冻结定价时钟，省略使用服务端当前时刻。 */now?:Date;
  /** ratio-only任务必须声明宿主可证明的最终token上限，否则拒绝提交。 */totalTokensBound?:number;
}
/** 一次任务从预留到结算必须持久化的完整定价上下文。 */
export interface TaskPricingContext {
  /** 同一源码版本/Schema冻结到任务完成，不使用当前插件替换历史定价。 */pluginKey:string;pluginVersion:string;sourceHash:string;usageSchema:UsageSchema;
  /** 仅包含声明字段的提交事实及u()预算边界。 */submissionFacts:TaskUsageFacts;bounds:TaskUsageBounds;
  /** true表示完成钩子应提供真实事实；false允许沿用提交已知事实。 */completionUsageRequired:boolean;
  /** legacy按次价true，完成token不会重新收费。 */perCall:boolean;
  /** Go先截断的基础额度、提交正数乘数乘积及冻结的最终legacy费用。 */baseQuota:number;multiplier:number;quotedQuota:number;
  /** ratio-only任务的最终token上限；固定/表达式不使用。 */totalTokensBound?:number;
}
/** JSON可持久化的任务价格；与文本snapshot通过kind严格区分。 */
export interface TaskPriceSnapshot extends PriceSnapshot {
  /** 任务账本标识；文本finalize不能误用任务快照。 */kind:'task';
  /** 任务只使用Go按次/按量倍率或u()表达式，不回退Nest测试legacy。 */mode:'fixed'|'ratio'|'expression';
  /** 完整固定源码/Schema/事实及预算范围。 */task:TaskPricingContext;
}
/** 供宿主同事务预留并持久任务的预算结果。 */
export interface TaskPriceQuote {/** 最大可接受预留及其不可变快照。 */amount:number;snapshot:TaskPriceSnapshot;}

/** 仅可信任务Runtime在验证同job的完整2xx终态响应后创建；不是HTTP客户端证明。 */
export interface TaskTerminalEvidence {
  /** 唯一支持的权威来源；普通HTTP错误或轮询中间态不得使用。 */kind:'provider-terminal';
  /** 必须与原reservation固定源码完全一致，不能改用当前新插件版本。 */pluginKey:string;pluginVersion:string;sourceHash:string;
  /** 已保存同一upstream_task_id的SHA256，Billing不存原始厂商任务凭证。 */providerTaskIdHash:string;
  /** 完整原始终态响应的SHA256，只用于审计，不保存响应正文。 */responseHash:string;
  /** 原生解析器确认的真实终态，必须与reconcileTask的outcome匹配。 */terminalStatus:'SUCCESS'|'FAILURE';
  /** 来源查询必须是完整2xx响应；404/超时/5xx不是任务失败证明。 */httpStatus:number;
  /** 宿主完成响应观测的服务端时间，单位epoch毫秒。 */observedAt:number;
}
