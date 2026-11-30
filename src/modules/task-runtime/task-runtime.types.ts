import type { LogIdentity } from '../billing/billing.service.js';
import type { Input } from '../../common/input.js';
import type { TaskPriceSnapshot, TaskUsageFacts } from '../pricing/task-pricing.types.js';
import type { PluginVersion } from '../plugins/plugin.types.js';

/** TaskIdentity只能由API Key认证服务/受信内部调用构造，不能直接展开HTTP body。 */
export interface TaskIdentity { /** 真实用户ID。 */ userId: number; /** 可选API Key ID。 */ keyId?: number; /** 实际授权路由组。 */ group: string; /** 用户所属组，用于冻结组倍率。 */ userGroup: string; /** 已鉴权admission时的非秘密名字，后续排队/结算不追随重命名。 */ logIdentity?: LogIdentity }
/** TaskSubmission是已通过JSON/native decode的任务输入，不含任何客户端价格或额度。 */
export interface TaskSubmission { /** 由宿主生成或校验的UUID幂等键。 */ requestId: string; /** 插件键。 */ pluginKey: string; /** 对外模型名。 */ model: string; /** 真实厂商JSON请求。 */ body: Input; /** 规范动作。 */ action: string; /** 当前网关路径，仅作安全provenance。 */ path: string }
/** TaskChannel是提交时已选定的出站快照，秘密只进入整体加密payload。 */
export interface TaskChannel { /** 持久渠道ID。 */ id: number; /** 真实Go厂商类型。 */ type: number; /** 已验证基础URL。 */ baseUrl: string; /** 上游凭证；禁止公开序列化。 */ key: string; /** 已映射厂商模型。 */ upstreamModel: string }
/** PinnedTaskPayload用于重启恢复，所有字段整体AES-GCM保存，执行不读取新插件替换旧源码。 */
export interface PinnedTaskPayload { /** 原始源码和清单/函数固定版本。 */ plugin: PluginVersion; /** 已认证资金身份。 */ identity: TaskIdentity; /** 规范原始输入。 */ submission: TaskSubmission; /** 固定渠道和原上游凭证。 */ channel: TaskChannel; /** 不可变任务价格。 */ price: TaskPriceSnapshot; /** schema验证过的提交计费事实。 */ facts: TaskUsageFacts }
/** TaskClaim代表某次租约，过期响应必须通过lease_token CAS或late-acceptance安全路径处理。 */
export interface TaskClaim extends Input { /** 唯一job/账本UUID。 */ request_id: string; /** 关联任务历史ID，SQL通常返回bigint文本。 */ task_history_id: string | number; /** 当前内部状态。 */ state: string; /** 本次唯一fencing token。 */ lease_token: string; /** 固定加密上下文。 */ payload_ciphertext: string; /** 可选原上游任务ID密文。 */ upstream_task_id_ciphertext: string | null; /** 总领取次数。 */ attempts: number; /** 当前查询次数。 */ poll_attempts: number; /** 最大查询次数。 */ max_poll_attempts: number }
/** ObservedResponse只有完整读取、有界JSON才成立，responseHash绑定实际原始响应字节。 */
export interface ObservedResponse { /** 实际HTTP状态。 */ status: number; /** 规范响应头；不含请求认证。 */ headers: Record<string, string>; /** 完整JSON。 */ body: unknown; /** 完整原始字节SHA256。 */ responseHash: string }
