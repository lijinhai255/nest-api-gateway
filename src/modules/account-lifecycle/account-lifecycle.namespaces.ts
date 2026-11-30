import type {SqlTransaction} from '../../infrastructure/database/database.types.js';
import {GO_OPTIONS_LOCK} from '../../infrastructure/settings/go-options.js';
import {lockAccountAffiliateAllocation} from '../../common/account-affiliate.js';
import type {AuthorizationService} from '../authorization/authorization.service.js';

/** @param email 已存原邮箱或空值。 @returns 与现email-ownership一致的锁key，不修改存储原邮箱。 */
export function lifecycleNormalizedEmail(email:unknown):string{if(typeof email!=='string')throw new Error('Invalid stored account identity');return email.trim().toLowerCase();}
/**
 * 在任何用户/凭证锁前取得现宿主同域namespace，绝不持锁跨网络。
 * @param client 本池READ COMMITTED活动事务。
 * @param authorization 仅策略锁服务，不反向importAuth/Users/OAuth/Recovery。
 * @param email preview原邮箱，随后仍须行锁下验证未变化。
 * @param github preview原GitHub数字/旧用户名兼容标识。
 * @returns GO→policy→email→GitHub→affiliate的锁全部持到事务结束。
 */
export async function lockLifecycleNamespaces(client:SqlTransaction,authorization:AuthorizationService,email:string,github:string):Promise<void>{
 await client.query('SELECT pg_advisory_xact_lock_shared($1)',[GO_OPTIONS_LOCK]);
 await authorization.lockPolicy(client,'exclusive');
 // normalized与subject只用于参数化同域锁；与现739201020/026宿主逐字相同，不另建锁命名空间。
 const normalized=lifecycleNormalizedEmail(email),subjects=[...new Set([github].filter(Boolean))].sort();
 if(normalized)await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,739201020))',[normalized]);
 for(const subject of subjects)await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,739201026))',['github:'+subject]);
 await lockAccountAffiliateAllocation(client);
}
