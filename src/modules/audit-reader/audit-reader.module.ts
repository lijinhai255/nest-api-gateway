import {Module} from '@nestjs/common';
import {DatabaseModule} from '../../infrastructure/database/database.module.js';
import {AuthModule} from '../auth/auth.module.js';
import {AuthorizationModule} from '../authorization/authorization.module.js';
import {AuditReaderController} from './audit-reader.controller.js';
import {AuditReaderService} from './audit-reader.service.js';

/** Reader单向依赖Auth/Authorization；Root Writer/Storage保持不依赖Reader，避免认证循环。 */
@Module({imports:[AuthModule,AuthorizationModule,DatabaseModule],controllers:[AuditReaderController],providers:[AuditReaderService]})
export class AuditReaderModule{}
