# Auth 模块

管理端登录、会话和权限。API Key 鉴权放在 api-keys，避免混淆管理端会话与调用凭证。

当前文件仅声明 Nest 模块边界。实现时按需要增加 controller、service、dto 和 repository，避免预先创建空业务类。
