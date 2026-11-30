import {Module} from '@nestjs/common';
import {DatabaseModule} from '../../infrastructure/database/database.module.js';
import {AuthorizationModule} from '../authorization/authorization.module.js';
import {AccountLifecycleService} from './account-lifecycle.service.js';
/** 唯一低层生命周期服务；无Auth/Users反向DI、HTTP/网络/金融写入。 */
@Module({imports:[DatabaseModule,AuthorizationModule],providers:[AccountLifecycleService],exports:[AccountLifecycleService]})
export class AccountLifecycleModule {}
