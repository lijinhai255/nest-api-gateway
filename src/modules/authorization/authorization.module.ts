import {Module} from '@nestjs/common';
import {DatabaseModule} from '../../infrastructure/database/database.module.js';
import {AuthorizationService} from './authorization.service.js';

/** U0内部规则能力；没有controllers/AuthModule/全局guard，不改变任何HTTP权限。 */
@Module({imports:[DatabaseModule],providers:[AuthorizationService],exports:[AuthorizationService]})
export class AuthorizationModule{}
