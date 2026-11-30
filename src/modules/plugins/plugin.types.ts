import type { Input } from '../../common/input.js';
import type { PluginInspection } from './runtime/plugin-engine.service.js';
/** PluginVersion是已编译版本；source/hash始终指向同一UTF-8源码。 */
export interface PluginVersion extends PluginInspection {
 /** key是Go的规范插件键，最长30字符。 */ key: string;
 /** version是清单semver。 */ version: string;
 /** source是原始源码，仅root详情可见。 */ source: string;
 /** source_hash是原始字节sha256。 */ source_hash: string;
 /** icon是可选受限data URI，只由图片接口返回。 */ icon: string;
 /** layer区分只读内置与数据库override。 */ layer: 'factory' | 'override';
 /** row仅override具备Go数据库字段。 */ row?: Input;
}
/** pluginStages是执行顺序；hook存在不代表所有host/厂商能力已经实现。 */
export const pluginStages = ['ingress', 'request', 'outbound', 'egress', 'reply'];
/** pluginLock在Go设置锁之后获得，串行化版本和实例引用变化。 */
export const pluginLock = 739201017;
