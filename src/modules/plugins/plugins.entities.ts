import { EntitySchema } from 'typeorm';
import { bigintColumn } from '../../infrastructure/database/entities/scalars.js';

/** TaskPluginEntity对应实际安装版本；工厂从受版本控制源码编译，不伪造持久记录。 */
export const TaskPluginEntity = new EntitySchema<Record<string, unknown>>({ name: 'TaskPlugin', tableName: 'task_plugins', columns: {
 id: bigintColumn({ primary: true, generated: 'increment' }), key: { type: 'varchar', length: 128 }, api_version: { type: 'integer' }, version: { type: 'varchar', length: 64 }, source: { type: 'text', select: false }, source_hash: { type: 'text' }, icon: { type: 'text', select: false, default: '' }, enabled: { type: 'boolean' }, active: { type: 'boolean' }, created_at: bigintColumn(), remark: { type: 'text', default: '' }, meta: { type: 'jsonb' }, hooks: { type: 'text', array: true },
} });
/** TaskHistoryEntity保留Go任务历史；不强加来源可能已删除用户/渠道的FK，不级联删账务。 */
export const TaskHistoryEntity = new EntitySchema<Record<string, unknown>>({ name: 'TaskHistory', tableName: 'task_history', columns: {
 id: bigintColumn({ primary: true, generated: 'increment' }), created_at: bigintColumn(), updated_at: bigintColumn(), task_id: { type: 'text' }, platform: { type: 'varchar', length: 128 }, user_id: bigintColumn(), group_name: { type: 'text', default: 'default' }, channel_id: bigintColumn({ default: 0 }), quota: bigintColumn({ default: 0 }), action: { type: 'text', default: '' }, status: { type: 'text' }, fail_reason: { type: 'text', default: '' }, submit_time: bigintColumn({ default: 0 }), start_time: bigintColumn({ default: 0 }), finish_time: bigintColumn({ default: 0 }), progress: { type: 'text', default: '' }, properties: { type: 'jsonb', nullable: true }, data: { type: 'jsonb', nullable: true, select: false }, private_data_ciphertext: { type: 'text', nullable: true, select: false }, is_historical: { type: 'boolean', default: false },
} });
/** pluginEntities由根应用统一加入唯一DataSource；此模块不建立第二个连接池。 */
export const pluginEntities = [TaskPluginEntity, TaskHistoryEntity];
