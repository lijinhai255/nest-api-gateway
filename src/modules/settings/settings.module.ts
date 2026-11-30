import {PricingModule} from '../pricing/pricing.module.js';
import {Module} from '@nestjs/common';
import {AuthModule} from '../auth/auth.module.js';
import {CommonModule} from '../../common/common.module.js';
import {DatabaseModule} from '../../infrastructure/database/database.module.js';
import {SettingsController} from './settings.controller.js';
import {SettingsService} from './settings.service.js';
import {StatusController} from '../status/status.controller.js';
/** 持久化站点配置及公开内容，依赖认证但不反向依赖Models/Relay。 */
@Module({imports:[DatabaseModule,CommonModule,AuthModule,PricingModule],controllers:[SettingsController,StatusController],providers:[SettingsService],exports:[SettingsService]})
export class SettingsModule{}
