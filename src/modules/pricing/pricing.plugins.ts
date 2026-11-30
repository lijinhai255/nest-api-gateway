import { compileBillingExpression } from "./expression/parser.js";
import { visitExpression } from "./expression/types.js";
/** root注入真实可执行插件元数据；Pricing不直接依赖插件运行时。 */
export const PRICING_PLUGIN_SOURCE = Symbol("PRICING_PLUGIN_SOURCE");
/** 插件使用该模型时允许提供的计费事实Schema。 */
export type UsageSchema = Record<string, { type?: string; enum?: unknown[]; example?: unknown; [key: string]: unknown }>;
/** 已注册且启用的插件；适配器不能把仅下载未执行的工厂声明为可收费。 */
export interface PricingPlugin {
    /** 真实插件标识及展示名。 */ key: string;
    name: string;
    /** 可执行源码固定版本与SHA256；任务定价必须与宿主pin完全一致。 */ version?: string;
    sourceHash?: string;
    /** 插件原生规范模型名；别名由渠道映射另行解析。 */ models: string[];
    /** true表示实际运行启用；false仅用于识别已停用但仍安装的覆盖。 */ enabled: boolean;
    /** true表示同一插件还提供聊天Relay，聊天价不可假冒任务价。 */ relay?: boolean;
    /** 默认与按模型覆盖的真实用量契约。 */ usageSchema?: UsageSchema;
    usageSchemas?: Record<string, UsageSchema>;
    /** 与默认Schema对应的去敏计费事实样本，用于配置预检。 */ usageExamples?: Record<string, unknown>[];
    /** 真实extractUsageOnComplete钩子存在时为true，任务必须提供可信完成事实。 */ completionUsageRequired?: boolean;
}
/** 元数据读取不执行插件、不产生网络请求或扣费。 */
export interface PricingPluginSource {
    /** @returns 当前真实注册及已安装停用插件。 */ list(): Promise<PricingPlugin[]>;
}
/** @param plugin 真实插件。 @param model 规范模型。 @returns 此模型覆盖或默认计费Schema。 */
export function pluginSchema(plugin: PricingPlugin, model: string): UsageSchema {
    return plugin.usageSchemas?.[model] ?? plugin.usageSchema ?? {};
}
/** @param expression 待验证公式。 @param schema 执行插件的事实Schema。 @param override 是否插件专属覆盖。 @param relay 插件是否同时提供聊天。 @returns 是否为该任务可收费的公式，聊天token/fixed均不兼容。 */
export function compatiblePluginExpression(expression: string, schema: UsageSchema, override = true, relay = false): boolean {
    const compiled = compileBillingExpression(expression);
    if (compiled.status !== "ready" || compiled.variables.size || compiled.functions.has("fixed")) return false;
    if (relay && !override && !compiled.functions.has("u")) return false;
    let compatible = true;
    visitExpression(compiled.ast, (node) => {
        if (node.kind === "call" && node.name === "u") {
            const key = node.args[0];
            if (key.kind !== "literal" || typeof key.value !== "string" || !Object.hasOwn(schema, key.value)) compatible = false;
        }
    });
    return compatible;
}
