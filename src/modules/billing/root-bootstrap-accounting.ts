import {BadRequestException,ConflictException,InternalServerErrorException} from '@nestjs/common';
import type {DatabaseService} from '../../infrastructure/database/database.service.js';
import type {SqlTransaction} from '../../infrastructure/database/database.types.js';
import {GO_OPTIONS_LOCK} from '../../infrastructure/settings/go-options.js';
import {ROOT_BOOTSTRAP_QUOTA,ROOT_SETUP_LOCK,type RootBootstrapInput,type RootBootstrapReceipt} from './root-bootstrap.types.js';

/** @param row 已受SQL固定金额约束的原始收据。 @returns 只含安全数字的原始资金事实，不查询当前余额。 */
function present(row:Record<string,unknown>):RootBootstrapReceipt{return{userId:Number(row.user_id),amount:Number(row.amount),balanceBefore:Number(row.balance_before),balanceAfter:Number(row.balance_after)};}
/**
 * 首次新Root独立授额，与注册/邀请/defaultKey完全分离；不创建虚假资金actor或日志。
 * @param database 唯一网关数据源，禁止第二连接池。
 * @param input 宿主新Root主键，不含金额或来自HTTP的角色覆盖。
 * @param client 已持GO_OPTIONS exclusive→setup锁的活动创建事务；调用方提交/回滚。
 * @returns 相同Root重试返回原收据且不改当前余额；不同Root复用单例409。
 * @throws 非同池事务、锁缺失、非新Root或非零初始金额400，任何SQL故障由宿主整笔回滚。
 */
export async function bootstrapRootCredit(database:DatabaseService,input:RootBootstrapInput,client:SqlTransaction):Promise<RootBootstrapReceipt>{
 if(!client?.manager?.queryRunner?.isTransactionActive||client.manager.dataSource!==database.dataSource)throw new BadRequestException('Root bootstrap requires the active gateway transaction');
 if(!input||!Number.isSafeInteger(input.userId)||input.userId<1)throw new BadRequestException('Invalid bootstrap root identity');
 // userId在首个await前复制，调用方后续修改input不能改变收据身份。
 const userId=input.userId;
 /** @returns 原收据，尚未初始化时undefined；既有不同Root的收据禁止覆盖。 */
 const existing=async()=>{const row=(await client.query('SELECT * FROM root_bootstrap_receipts WHERE id=1')).rows[0];if(!row)return undefined;const receipt=present(row);if(receipt.userId!==userId)throw new ConflictException('Root bootstrap receipt already belongs to another account');return receipt;};
 const previous=await existing();if(previous)return previous;
 // 只验证已持两把独占锁，不在用户行锁之后再获取全局锁造成反序。
 const held=(await client.query("SELECT count(DISTINCT objid)::int AS count FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory' AND classid=0 AND objsubid=1 AND granted AND mode='ExclusiveLock' AND objid=ANY($1::oid[])",[[GO_OPTIONS_LOCK,ROOT_SETUP_LOCK]])).rows[0];
 if(held?.count!==2)throw new BadRequestException('Root bootstrap requires setup locks before account locks');
 // xmin/created_at必须属于当前事务且没有其它用户，不能给旧Root或非空库补发。
 const user=(await client.query('SELECT u.id,u.role,u.status,u.deleted_at,u.quota,u.used_quota,u.request_count,(u.xmin::text::bigint=txid_current()%4294967296 AND u.created_at=transaction_timestamp()) AS inserted_here,NOT EXISTS(SELECT 1 FROM users other WHERE other.id<>u.id) AS only_user FROM users u WHERE u.id=$1 FOR UPDATE OF u',[userId])).rows[0];
 const repeated=await existing();if(repeated)return repeated;
 if(!user||user.inserted_here!==true||user.only_user!==true||Number(user.role)!==100||Number(user.status)!==1||user.deleted_at!==null||String(user.quota)!=='0'||String(user.used_quota)!=='0'||String(user.request_count)!=='0')throw new BadRequestException('Root bootstrap requires a newly inserted zero-balance root');
 // UPDATE必须真实影响一行且返回实际100M；BEFORE触发器抑制/改写不能靠常量收据冒充入账。
 const credited=await client.query('UPDATE users SET quota=$1,updated_at=now() WHERE id=$2 AND quota=0 RETURNING quota',[ROOT_BOOTSTRAP_QUOTA,userId]);
 if(credited.rowCount!==1||credited.rows.length!==1||String(credited.rows[0]!.quota)!==String(ROOT_BOOTSTRAP_QUOTA))throw new InternalServerErrorException('Root bootstrap credit was not applied');
 const recorded=await client.query('INSERT INTO root_bootstrap_receipts(id,user_id,amount,balance_before,balance_after) VALUES(1,$1,$2,0,$2) RETURNING *',[userId,ROOT_BOOTSTRAP_QUOTA]);
 if(recorded.rowCount!==1||recorded.rows.length!==1)throw new InternalServerErrorException('Root bootstrap receipt was not recorded');
 return present(recorded.rows[0]!);
}
