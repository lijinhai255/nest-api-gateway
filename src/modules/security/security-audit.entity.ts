import { EntitySchema } from 'typeorm';
import { bigintColumn } from '../../infrastructure/database/entities/scalars.js';

/** 安全变更审计实体；只接受服务器挑选的事件元数据，不存原始请求/凭证。 */
export const SecurityAuditEventEntity = new EntitySchema<Record<string, unknown>>({ name: 'SecurityAuditEvent', tableName: 'security_audit_events', columns: {
  id: bigintColumn({ primary: true, generated: 'increment' }), user_id: bigintColumn(), event_key: { type: 'text' }, params_json: { type: 'jsonb', default: {} }, created_at: { type: 'timestamptz', default: () => 'now()' },
}, relations: { user: { type: 'many-to-one', target: 'GatewayUser', joinColumn: { name: 'user_id' }, nullable: false, cascade: false } } });
