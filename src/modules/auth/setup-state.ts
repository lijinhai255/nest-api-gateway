import {InternalServerErrorException} from '@nestjs/common';
import type {SecretsService} from '../../common/secrets.service.js';
import {EntitySchema} from 'typeorm';
import type {SqlTransaction} from '../../infrastructure/database/database.types.js';
import {bigintColumn} from '../../infrastructure/database/entities/scalars.js';
import {GO_OPTIONS_LOCK,writeGoOptions} from '../../infrastructure/settings/go-options.js';
import {ROOT_SETUP_LOCK} from '../billing/root-bootstrap.types.js';
/** 当前Nest兼容后端版本，不接收客户端指定marker元数据。 */
const setupVersion='0.3.0-compat-preview';
/** Go GetSetup响应；完成时其余两个字段保留Go零值。 */
export interface SetupStatus { /** 持久marker是否存在。 */status:boolean;/** 未初始化时是否已有未软删Root。 */root_init:boolean;/** 未初始化时postgres，完成时Go零值空串。 */database_type:string }
/** 初始化marker不是余额凭据，也不意味着可向已有Root补发资金。 */
export const SystemSetupEntity=new EntitySchema<Record<string,unknown>>({name:'SystemSetup',tableName:'system_setup',columns:{
 /** 全库唯一初始化状态，固定1。 */id:{type:'smallint',primary:true,default:1},
 /** 实际执行初始化/兼容修复的后端版本。 */version:{type:'varchar',length:50},
 /** Unix秒；历史/升级marker修复以本次实际时间记录。 */initialized_at:bigintColumn({default:()=> 'floor(extract(epoch FROM now()))::bigint'}),
}});
/** @param client 初始化同一活动事务。 @returns 按全局设置→setup顺序持锁，避免反序获取。 */
export async function lockSetup(client:SqlTransaction):Promise<void>{await client.query('SELECT pg_advisory_xact_lock($1)',[GO_OPTIONS_LOCK]);await client.query('SELECT pg_advisory_xact_lock($1)',[ROOT_SETUP_LOCK]);}
/** @param client 同池查询入口，可为全局只读或活动事务。 @returns 与Go GetSetup一致的持久marker/运行时Root存在性。 */
export async function readSetupStatus(client:Pick<SqlTransaction,'query'>):Promise<SetupStatus>{const row=(await client.query('SELECT EXISTS(SELECT 1 FROM system_setup WHERE id=1) AS initialized,EXISTS(SELECT 1 FROM users WHERE role=100 AND deleted_at IS NULL) AS root_exists')).rows[0]!;return row.initialized===true?{status:true,root_init:false,database_type:''}:{status:false,root_init:row.root_exists===true,database_type:'postgres'};}
/** @param client 已持初始化锁的事务。 @returns 持久化单例marker，不创建用户、资金或日志；重复调用不覆盖原时间/版本。 */
export async function markSetup(client:SqlTransaction):Promise<void>{await client.query('INSERT INTO system_setup(id,version) VALUES(1,$1) ON CONFLICT(id) DO NOTHING',[setupVersion]);if(!(await client.query('SELECT 1 FROM system_setup WHERE id=1')).rowCount)throw new InternalServerErrorException('Setup marker was not persisted');}
/** @param client 已持两初始化锁的事务。 @returns 如Go CheckSetup，仅已有未软删Root且无marker时补状态，不改变资产或模式。 */
export async function repairSetupMarker(client:SqlTransaction):Promise<void>{const status=await readSetupStatus(client);if(!status.status&&status.root_init)await markSetup(client);}

/**
 * 写入并核对两项真实加密模式；存储触发器静默丢弃不是成功，不影响无关注册/邮件选项。
 * @param client 已持设置/setup锁的同一事务。
 * @param secrets 当前部署加密器，不继承其它选项作为bootstrap资金政策。
 * @param modes 经过HTTP严格bool检查的两项独立Go模式。
 * @returns 实际解密后的保存值与目标相同才完成；任何故障让宿主整体回滚。
 */
export async function persistSetupModes(client:SqlTransaction,secrets:SecretsService,modes:{/** Go自用模式。 */SelfUseModeEnabled:boolean;/** Go页脚演示flag，不是只读安全策略。 */DemoSiteEnabled:boolean}):Promise<void>{
 // expected是固定两键的字符串目标；stored仅取这两项密文，避免耦合奖励/defaultKey配置。
 const expected={SelfUseModeEnabled:String(modes.SelfUseModeEnabled),DemoSiteEnabled:String(modes.DemoSiteEnabled)};
 await writeGoOptions(client,secrets,expected);
 const stored=new Map((await client.query('SELECT key,value FROM gateway_settings WHERE key=ANY($1::text[])',[Object.keys(expected).map(key=>'go.option.'+key)])).rows.map(row=>[String(row.key),row.value]));
 for(const[key,value]of Object.entries(expected)){const wrapper=stored.get('go.option.'+key)as{ciphertext?:unknown}|undefined;if(typeof wrapper?.ciphertext!=='string'||secrets.decrypt(wrapper.ciphertext)!==value)throw new InternalServerErrorException('Setup modes were not persisted');}
}
