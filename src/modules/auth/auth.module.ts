import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../infrastructure/database/database.module.js';
import { AuthController } from './auth.controller.js';
import { SessionController } from '../security/session.controller.js';
import { AuthService } from './auth.service.js';

/** 管理端口令登录、服务器会话和单次敏感操作凭证；API Key 鉴权在 api-keys。 */
@Module({ imports: [DatabaseModule], controllers: [AuthController, SessionController], providers: [AuthService], exports: [AuthService] })
export class AuthModule {}
