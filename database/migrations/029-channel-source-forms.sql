-- Go原表单仅用于敏感权限比较；旧行未知，不生成猜测默认值或明文raw。
ALTER TABLE channels ADD COLUMN go_form_ciphertext TEXT NULL;
COMMENT ON COLUMN channels.go_form_ciphertext IS 'Server-only authenticated encrypted Go raw form; never expose in management DTOs';
