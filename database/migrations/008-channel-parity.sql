-- 保留已导入Go渠道类型与分组；不改写历史迁移或凭证密文。
ALTER TABLE channels DROP CONSTRAINT IF EXISTS channels_type_check;
ALTER TABLE channels ADD CONSTRAINT channels_type_check CHECK (type IN (1,24,26,45));
ALTER TABLE channels DROP CONSTRAINT IF EXISTS channels_group_names_check;
ALTER TABLE channels ADD CONSTRAINT channels_group_names_check CHECK (cardinality(group_names)>0);
-- Go优先级为可空int64；JSON仍限制在安全整数范围，NULL撤销时需原样恢复。
ALTER TABLE channels ALTER COLUMN priority TYPE BIGINT;
ALTER TABLE channels ALTER COLUMN priority DROP NOT NULL;
ALTER TABLE channels ADD CONSTRAINT channels_priority_safe CHECK (priority BETWEEN -9007199254740991 AND 9007199254740991);
