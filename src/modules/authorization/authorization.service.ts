import {Injectable} from '@nestjs/common';
import {DatabaseService} from '../../infrastructure/database/database.service.js';
import type {SqlTransaction} from '../../infrastructure/database/database.types.js';
import type {OverridePolicy,Permission,PermissionMatrix,PermissionUpdate,PolicyRow} from './authorization.types.js';
import {knownResource,permissionCatalog} from './permission.catalog.js';
import {canPermission,effectivePermissions,userOverridePolicies,validatePolicyRows} from './permission.policy.js';

/** 域隔离的PG事务锁；调用方先GO_OPTIONS、再本锁、后邮箱/用户/凭证/实体锁。 */
export const AUTHORIZATION_POLICY_LOCK=739201027;
/** 仅选择固定规则列，BIGSERIAL id不成为授权输入。 */
const fields='ptype,subject,resource,action,effect,legacy_scope AS "legacyScope",legacy_extra AS "legacyExtra",source_ordinal AS "sourceOrdinal"';

/** 内部规则存储，不解析凭证、不授予HTTP权限、不持有进程权限缓存。 */
@Injectable()
export class AuthorizationService {
  /** @param database 项目唯一DataSource；没有第二连接池或Go数据库回退。 */
  constructor(private readonly database:DatabaseService){}

  /** @param client 调用方活动QueryRunner包装。 @returns 同池活动事务成立；否则拒绝在其它池/非事务里操作。 */
  private assertTransaction(client:SqlTransaction):void{
    // runner必须属于同一业务池，不能用global manager或另一个DataSource伪造事务能力。
    const runner=client?.manager?.queryRunner;
    if(!runner||runner.connection!==this.database.dataSource||!runner.isTransactionActive)throw new Error('Authorization requires a same-pool active transaction');
  }
  /** @param value 内部真实用户ID。 @returns 正安全整数，否则拒绝构造subject。 */
  private assertUserId(value:number):void{if(!Number.isSafeInteger(value)||value<1)throw new Error('Invalid authorization user ID');}

  /**
   * 在调用方事务取得策略锁；本方法不取得用户锁，宿主负责固定锁序。
   * @param client 唯一池活动事务。
   * @param mode shared供受保护写操作、exclusive供规则变更；非法模式拒绝。
   * @returns 锁持有至宿主commit/rollback，不自行结束事务。
   */
  async lockPolicy(client:SqlTransaction,mode:'shared'|'exclusive'):Promise<void>{
    this.assertTransaction(client);
    if(mode!=='shared'&&mode!=='exclusive')throw new Error('Invalid authorization lock mode');
    await client.query(mode==='shared'?'SELECT pg_advisory_xact_lock_shared($1)':'SELECT pg_advisory_xact_lock($1)',[AUTHORIZATION_POLICY_LOCK]);
  }
  /** @param client 同池活动事务。 @returns 确认调用方已经先取得exclusive策略锁；shared不允许改grant。 */
  private async assertExclusive(client:SqlTransaction):Promise<void>{
    this.assertTransaction(client);
    // locked来自当前backend真实pg_locks，不能由JS布尔标志或其它连接上的锁替代。
    const locked=(await client.query("SELECT 1 FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory' AND classid=0 AND objid=$1::oid AND objsubid=1 AND granted AND mode='ExclusiveLock'",[AUTHORIZATION_POLICY_LOCK])).rows[0];
    if(!locked)throw new Error('Exclusive authorization policy lock must precede user locks');
  }
  /** @param client 可选同池事务；省略使用唯一池一次只读查询。 @returns 稳定id顺序原始规则快照，旧scope保留且p行损坏拒绝。 */
  async readRules(client?:SqlTransaction):Promise<PolicyRow[]>{
    if(client)this.assertTransaction(client);
    // rows只留在服务端；此U0模块没有任何HTTP路由输出底层subject/策略行。
    const rows=(await(client??this.database).query(`SELECT ${fields} FROM authorization_policy_rules ORDER BY id`)).rows as unknown as PolicyRow[];
    validatePolicyRows(rows);return rows;
  }
  /** @param userId 已由Auth确定的用户。 @param role 当前数据库角色。 @param client 可选已锁事务。 @returns 全目录有效布尔矩阵，不认证/序列化用户。 */
  async capabilities(userId:number,role:number,client?:SqlTransaction):Promise<PermissionMatrix>{this.assertUserId(userId);return effectivePermissions(userId,role,await this.readRules(client));}
  /** @param userId 当前用户。 @param role 当前角色。 @param permission 服务器动作。 @param client 可选同池事务。 @returns 当前规则是否允许；不取代host凭证/目标重验。 */
  async can(userId:number,role:number,permission:Permission,client?:SqlTransaction):Promise<boolean>{
    this.assertUserId(userId);
    // requested在读取数据库之前固定动作，调用方随后修改共享描述符不能更换正在检查的权限。
    const requested={resource:permission.resource,action:permission.action};
    return canPermission(userId,role,requested,await this.readRules(client));
  }

  /**
   * 同一活动事务按已知resource替换用户overrides；不接收actor角色，不替代未来Root/proof检查。
   * @param client 调用方先持exclusive策略锁的同池事务。
   * @param userId 已由宿主校验的目标用户。
   * @param matrix 提交resource集合；null resource清其overrides，整体{}不全清，未知键忽略。
   * @returns 已验证真实落库的规则集合；失败抛错让宿主整笔rollback，不自行提交或修改会话/资金。
   */
  async replaceUserPermissions(client:SqlTransaction,userId:number,matrix:PermissionUpdate):Promise<void>{
    this.assertUserId(userId);
    if(!matrix||typeof matrix!=='object'||Array.isArray(matrix))throw new Error('Invalid authorization permission matrix');
    // submitted在首次await前复制已校验布尔事实；调用方后续修改不能改变本次grant/deny。
    const submitted:PermissionUpdate=Object.create(null) as PermissionUpdate;
    for(const[resource,actions]of Object.entries(matrix)){
      if(actions!==null&&(typeof actions!=='object'||Array.isArray(actions)||Object.values(actions).some(value=>typeof value!=='boolean')))throw new Error('Invalid authorization permission matrix');
      submitted[resource]=actions===null?null:{...actions};
    }
    await this.assertExclusive(client);
    // rows固定当前Admin role baseline，subject是唯一参数化的当前用户，而非客户端SQL片段。
    const rows=await this.readRules(client),subject=`user:${userId}`;
    for(const[resource,actions]of Object.entries(submitted)){
      if(!knownResource(resource))continue;
      const desired=userOverridePolicies(resource,actions,rows);
      await client.query("DELETE FROM authorization_policy_rules WHERE ptype='p' AND subject=$1 AND resource=$2",[subject,resource]);
      for(const policy of desired){
        // inserted必须是实际RETURNING事实；触发器抑制/改写grant或deny都不能报告成功。
        const inserted=await client.query(`INSERT INTO authorization_policy_rules(ptype,subject,resource,action,effect)VALUES('p',$1,$2,$3,$4) RETURNING ${fields}`,[subject,resource,policy.action,policy.effect]);
        const row=inserted.rows[0] as unknown as PolicyRow|undefined;
        if(inserted.rowCount!==1||inserted.rows.length!==1||!row||row.ptype!=='p'||row.subject!==subject||row.resource!==resource||row.action!==policy.action||row.effect!==policy.effect||row.legacyScope!==''||row.legacyExtra!==''||row.sourceOrdinal!==null)throw new Error('Authorization policy insert was not applied');
      }
      await this.assertResource(client,subject,resource,desired);
    }
  }
  /** @param client 先持exclusive锁的同池事务。 @param subject 固定user subject。 @param resource 已知资源。 @param desired 应有的新差异。 @returns 最终集合与实际库一致，否则让宿主回滚。 */
  private async assertResource(client:SqlTransaction,subject:string,resource:string,desired:OverridePolicy[]):Promise<void>{
    // actual不只核对INSERT rowCount，还检查DELETE被抑制后旧allow/deny是否残留。
    const actual=(await client.query(`SELECT ${fields} FROM authorization_policy_rules WHERE ptype='p' AND subject=$1 AND resource=$2 ORDER BY action,effect`,[subject,resource])).rows as unknown as PolicyRow[];
    if(actual.length!==desired.length||actual.some((row,index)=>row.action!==desired[index].action||row.effect!==desired[index].effect||row.legacyScope!==''||row.legacyExtra!==''||row.sourceOrdinal!==null))throw new Error('Authorization policy replacement was not applied');
  }
  /** @param client 先持exclusive锁的同池事务。 @param userId 目标用户。 @returns 清已知resource全部override；未知资源/非p原行保留，不撤销任何凭证。 */
  async clearUserPermissions(client:SqlTransaction,userId:number):Promise<void>{
    this.assertUserId(userId);await this.assertExclusive(client);
    // resources仅来自固定catalog，绝不把外部文本拼成表/列名。
    const resources=permissionCatalog().map(resource=>resource.resource),subject=`user:${userId}`;
    await client.query("DELETE FROM authorization_policy_rules WHERE ptype='p' AND subject=$1 AND resource=ANY($2::text[])",[subject,resources]);
    const remaining=(await client.query("SELECT 1 FROM authorization_policy_rules WHERE ptype='p' AND subject=$1 AND resource=ANY($2::text[]) LIMIT 1",[subject,resources])).rows[0];
    if(remaining)throw new Error('Authorization policy clearing was not applied');
  }
}
