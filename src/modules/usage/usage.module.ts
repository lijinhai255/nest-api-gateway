import { UsageExportController } from './usage-export.controller.js';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { UsageController } from './usage.controller.js';
import { UsageService } from './usage.service.js';

/** 请求用量、任务用量、账单查询和统计；业务日志不记录密钥和原始人物图片。 */
@Module({ imports: [AuthModule], controllers: [UsageExportController, UsageController], providers: [UsageService] })
export class UsageModule {}
