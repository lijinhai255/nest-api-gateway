import {Module} from '@nestjs/common';
import {DatabaseModule} from '../../infrastructure/database/database.module.js';
import {AuditWriterService} from './audit-writer.service.js';

/** 仅DB→Writer；Auth可导入它，Reader单独依赖Auth，避免认证/审计环。 */
@Module({imports:[DatabaseModule],providers:[AuditWriterService],exports:[AuditWriterService]})
export class AuditStorageModule {}
