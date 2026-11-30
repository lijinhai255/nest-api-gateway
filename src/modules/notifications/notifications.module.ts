import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../infrastructure/database/database.module.js';
import { CommonModule } from '../../common/common.module.js';
import { AccountMailService } from './account-mail.service.js';

/** 账号邮件的唯一静态模块，不导入Auth/Recovery，避免循环和不同仪式持有不同传输实例。 */
@Module({imports:[DatabaseModule,CommonModule],providers:[AccountMailService],exports:[AccountMailService]})
export class NotificationsModule{}
