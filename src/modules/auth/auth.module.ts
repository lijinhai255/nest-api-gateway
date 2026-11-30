import { Module } from '@nestjs/common';

/** 管理端登录、会话和权限。API Key 鉴权放在 api-keys，避免混淆管理端会话与调用凭证。 */
@Module({})
export class AuthModule {}
