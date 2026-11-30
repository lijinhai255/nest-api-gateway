import type { Input } from '../../common/input.js';
/** RequestPluginScope是管理员确认的模型/渠道范围，与当前声明取交集。 */
export interface RequestPluginScope { /** 空表示所有模型。 */ models: string[]; /** 空表示所有渠道；0尚未选渠道不匹配非空范围。 */ channel_types: number[] }
/** RequestPluginInstance保留Go实例字段，保存顺序决定同一作用域内的执行顺序。 */
export interface RequestPluginInstance {
 /** 持久实例ID；省略时服务端随机生成。 */ id: string;
 /** root显示名称，1..64 Unicode字符。 */ name: string;
 /** 实际插件键。 */ plugin: string;
 /** false不参与运行。 */ enabled: boolean;
 /** true进入全局作用域。 */ global: boolean;
 /** 指定分组作用域。 */ groups: string[];
 /** 可选具体模型限制，空表示全部。 */ models: string[];
 /** schema验证、默认值应用后的原始配置；存储整体加密。 */ config: Input;
 /** 仅确认声明或保持旧确认范围时允许。 */ plugin_scope?: RequestPluginScope;
}
/** RequestPluginInput描述真实请求，用户信息由服务端提供而非客户端信任。 */
export interface RequestPluginInput {
 /** 当前协议；支持openai/openai_responses/claude/gemini。 */ format: string;
 /** 当前网关请求路径。 */ path?: string;
 /** 已选对外模型；插件不能修改model/stream。 */ model: string;
 /** 可选已确定组。 */ group?: string;
 /** 待处理JSON请求体，不含上游认证头。 */ body: Input;
 /** 可选渠道，仅供作用域/已映射模型上下文；不包含上游凭证。 */ channel?: { id: number; type: number; bound: string[]; upstreamModel?: string };
 /** 服务端已验证用户标识。 */ user?: { id: number; username: string };
 /** 可选由宿主模型解析器确定的修饰符强度，优先于body；不信任客户端独立字段。 */ modifierEffort?: string;
 /** 可选一次完整回复；流式检查由后续专门适配器处理。 */ reply?: string;
}
