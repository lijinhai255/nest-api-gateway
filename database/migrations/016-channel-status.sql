-- 早期网关0手动/2自动迁移为Go的2手动/3自动；0只保留为历史兼容值。
-- 新的Go数据导入应在本迁移之后执行，避免将导入的手动禁用2当成早期自动禁用。
ALTER TABLE channels DROP CONSTRAINT IF EXISTS channels_status_check;
UPDATE channels SET status=CASE status WHEN 0 THEN 2 WHEN 2 THEN 3 ELSE status END;
ALTER TABLE channels ADD CONSTRAINT channels_status_check CHECK (status IN (0,1,2,3));
