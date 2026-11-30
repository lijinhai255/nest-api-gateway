import { EntitySchema } from 'typeorm';
import { bigintColumn } from './scalars.js';

/** ChannelRow 保留上游密文和已验证配置，控制器从不直接返回实体。 */
export interface ChannelRow extends Record<string, unknown> {
  /** 渠道安全整数 ID。 */ id: number;
  /** 当前只支持 OpenAI-compatible 类型 1。 */ type: number;
  /** 管理员显示名称。 */ name: string;
  /** 1 启用、0 手动禁用、2 自动禁用。 */ status: number;
  /** AES-GCM 上游凭证密文。 */ key_ciphertext: string;
  /** 已通过主机白名单校验的 URL。 */ base_url: string;
  /** 对外模型名称列表。 */ models: string[];
  /** 当前固定 default。 */ group_names: string[];
  /** 路由优先级。 */ priority: number;
  /** 创建 Unix 秒。 */ created_time: number;
  /** 上次测试 Unix 秒。 */ test_time: number;
  /** 上次响应耗时毫秒。 */ response_time: number;
  /** 余额更新时间 Unix 秒。 */ balance_updated_time: number;
  /** 已校验的非凭证配置 JSON。 */ payload: Record<string, unknown>;
}

/** ChannelEntity 不增加到历史日志/流水的反向级联或外键。 */
export const ChannelEntity = new EntitySchema<ChannelRow>({ name: 'GatewayChannel', tableName: 'channels', columns: {
  id: bigintColumn({ primary: true, generated: 'increment' }), type: { type: 'integer', default: 1 }, name: { type: 'varchar', length: 128 },
  status: { type: 'integer', default: 1 }, key_ciphertext: { type: 'text' }, base_url: { type: 'text' }, models: { type: 'text', array: true },
  group_names: { type: 'text', array: true, default: () => "ARRAY['default']::text[]" }, priority: { type: 'integer', default: 0 },
  created_time: bigintColumn({ default: () => 'floor(extract(epoch FROM now()))' }), test_time: bigintColumn({ default: 0 }),
  response_time: { type: 'integer', default: 0 }, balance_updated_time: bigintColumn({ default: 0 }), payload: { type: 'jsonb', default: () => "'{}'::jsonb" },
} });
