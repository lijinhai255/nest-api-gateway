import {ForbiddenException,Injectable} from '@nestjs/common';
import {DatabaseService} from '../../infrastructure/database/database.service.js';
import type {SqlTransaction} from '../../infrastructure/database/database.types.js';
import type {OverridePolicy,Permission,PermissionMatrix,PermissionUpdate,PolicyRow,UserPermissionWritePlan} from './authorization.types.js';
import {knownResource,permissionCatalog} from './permission.catalog.js';
import {canPermission,effectivePermissions,userOverridePolicies,validatePolicyRows} from './permission.policy.js';

/** 域隔离的PG事务锁；调用方先GO_OPTIONS、再本锁、后邮箱/用户/凭证/实体锁。 */
export const AUTHORIZATION_POLICY_LOCK=739201027;
/** 仅选择固定规则列，BIGSERIAL id不成为授权输入。 */
const fields='ptype,subject,resource,action,effect,legacy_scope AS "legacyScope",legacy_extra AS "legacyExtra",source_ordinal AS "sourceOrdinal"';

/** Go RequirePermission的明确403类型；HTTP宿主可按类型保留无code信封，不解析错误消息。 */
export class AuthorizationPermissionDenied extends ForbiddenException {
  /** 构造固定安全消息，不包含被拒动作、原始规则或凭证。 */
  constructor(){super({success:false,message:'Unauthorized, insufficient privileges'});}
}

/** 内部规则存储，不解析凭证、不授予HTTP权限、不持有进程权限缓存。 */
@Injectable()
export class AuthorizationService {
  /** 不可伪造的临时写计划绑定，key回收即释放；不是跨请求授权cache。 */
  private readonly writePlans=new WeakMap<UserPermissionWritePlan,SqlTransaction>();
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
  /**
   * 验证当前连接持有策略锁，不在用户/凭证锁之后补取任何锁。
   * @param client 唯一池活动事务，宿主须先调用lockPolicy取得shared或exclusive事务锁。
   * @returns pg_locks只确认backend/命名空间/mode/granted，不能区分session/xact来源或反推取得顺序。
   * @throws 非项目默认READ COMMITTED、缺少先行策略锁或事务无效时抛内部合同错误，不伪装为权限403。
   */
  private async assertPolicyLock(client:SqlTransaction):Promise<void>{
    this.assertTransaction(client);
    // snapshot同次核对项目默认隔离级别与当前backend单BIGINT真锁，不能由JS标记代替。
    const snapshot=(await client.query("SELECT current_setting('transaction_isolation') AS isolation,EXISTS(SELECT 1 FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory' AND classid=0 AND objid=$1::oid AND objsubid=1 AND granted AND mode IN('ShareLock','ExclusiveLock')) AS locked",[AUTHORIZATION_POLICY_LOCK])).rows[0];
    // RR/Serializable可在取锁前建立旧grant快照；本线性化强化不冒充Go原有隔离约束。
    if(snapshot?.isolation!=='read committed')throw new Error('Authorization requires read committed transaction isolation');
    if(snapshot.locked!==true)throw new Error('Shared or exclusive authorization policy lock must precede user locks');
  }
  /** @param client 可选同池事务；省略使用唯一池一次只读查询。 @returns 稳定id顺序原始规则快照，旧scope保留且p行损坏拒绝。 */
  async readRules(client?:SqlTransaction):Promise<PolicyRow[]>{
    if(client)this.assertTransaction(client);
    // rows只留在服务端；此U0模块没有任何HTTP路由输出底层subject/策略行。
    const rows=(await(client??this.database).query(`SELECT ${fields} FROM authorization_policy_rules ORDER BY id`)).rows as unknown as PolicyRow[];
    validatePolicyRows(rows);return rows;
  }
  /** @param userId 已由Auth确定的用户。 @param role 当前数据库角色。 @param client 可选已锁事务。 @returns 全目录有效布尔矩阵，不认证/序列化用户。 */
  async capabilities(userId:number,role:number,client?:SqlTransaction):Promise<PermissionMatrix>{
    this.assertUserId(userId);if(client)this.assertTransaction(client);
    // rules仅Admin实际决策需要；Root>=100/member<10不读取或验证损坏规则/故障存储。
    const rows=Number.isSafeInteger(role)&&role>=10&&role<100?await this.readRules(client):[];
    return effectivePermissions(userId,role,rows);
  }
  /** @param userId 当前用户。 @param role 当前角色。 @param permission 服务器动作。 @param client 可选同池事务。 @returns 当前规则是否允许；不取代host凭证/目标重验。 */
  async can(userId:number,role:number,permission:Permission,client?:SqlTransaction):Promise<boolean>{
    this.assertUserId(userId);
    if(client)this.assertTransaction(client);
    // requested在读取数据库之前固定动作，调用方随后修改共享描述符不能更换正在检查的权限。
    const requested={resource:permission.resource,action:permission.action};
    // 角色短路与Go resolver一致；先行client合同仍验证，未知动作由纯策略处理。
    const rows=Number.isSafeInteger(role)&&role>=10&&role<100?await this.readRules(client):[];
    return canPermission(userId,role,requested,rows);
  }

  /**
   * 在宿主已持策略锁且已由Auth重验当前凭证后，检查固定动作并返回实时完整矩阵。
   * @param client 同池活动事务，宿主须用lockPolicy先取事务策略锁、后用户/凭证/实体；本方法不认证或加锁。
   * @param actor Auth.assertSecurityActor返回的当前服务器id/role，禁止使用请求body或旧UI能力。
   * @param required 服务器固定动作集合；首次await前复制，空数组仍要求真实策略锁。
   * @returns 当前目录完整有效矩阵；Root可允许未知动作，但不会把未知键加到矩阵。
   * @throws AuthorizationPermissionDenied 任一动作被拒时返回Go固定403；规则/事务损坏抛内部错误使宿主回滚。
   */
  async assertPermissions(client:SqlTransaction,actor:{id:number;role:number},required:readonly Permission[]):Promise<PermissionMatrix>{
    this.assertTransaction(client);
    // userId/role/requested固定首次await之前的服务端事实，异步等待不能偷换目标或待检动作。
    const userId=actor.id,role=actor.role,requested=required.map(permission=>({resource:permission.resource,action:permission.action}));
    this.assertUserId(userId);
    await this.assertPolicyLock(client);
    // rows只读取一次当前事务快照，避免逐动作查询形成彼此不同的有效矩阵。
    const rows=Number.isSafeInteger(role)&&role>=10&&role<100?await this.readRules(client):[];
    if(requested.some(permission=>!canPermission(userId,role,permission,rows)))throw new AuthorizationPermissionDenied();
    return effectivePermissions(userId,role,rows);
  }

  /**
   * 同一活动事务按已知resource替换用户overrides；不接收actor角色，不替代未来Root/proof检查。
   * @param client 调用方先持exclusive策略锁的同池事务。
   * @param userId 已由宿主校验的目标用户。
   * @param matrix 提交resource集合；null resource清其overrides，整体{}不全清，未知键忽略。
   * @returns 已验证的不可变终态计划；宿主其余副作用结束后须用assertUserPermissionsWritten再次核对，不自行提交/改会话资金。
   */
  async replaceUserPermissions(client:SqlTransaction,userId:number,matrix:PermissionUpdate):Promise<UserPermissionWritePlan>{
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
    // writes在第一条DML前固定所有submitted资源；不能用已被前一写入改过的规则重算后续意图。
    const writes=Object.entries(submitted).filter(([resource])=>knownResource(resource)).map(([resource,actions])=>({resource,desired:userOverridePolicies(resource,actions,rows)}));
    // expected包含完整目标subject旧规则，再仅替换提交资源；plan绑定其冻结副本。
    let expected=rows.filter(row=>row.subject===subject);
    for(const{resource,desired}of writes)expected=[...expected.filter(row=>row.ptype!=='p'||row.resource!==resource),...desired.map(policy=>({ptype:'p',subject,resource,action:policy.action,effect:policy.effect,legacyScope:'',legacyExtra:'',sourceOrdinal:null}))];
    const plan=this.registerWritePlan(client,userId,expected);
    for(const{resource,desired}of writes){
      await client.query("DELETE FROM authorization_policy_rules WHERE ptype='p' AND subject=$1 AND resource=$2",[subject,resource]);
      for(const policy of desired){
        // inserted必须是实际RETURNING事实；触发器抑制/改写grant或deny都不能报告成功。
        const inserted=await client.query(`INSERT INTO authorization_policy_rules(ptype,subject,resource,action,effect)VALUES('p',$1,$2,$3,$4) RETURNING ${fields}`,[subject,resource,policy.action,policy.effect]);
        const row=inserted.rows[0] as unknown as PolicyRow|undefined;
        if(inserted.rowCount!==1||inserted.rows.length!==1||!row||row.ptype!=='p'||row.subject!==subject||row.resource!==resource||row.action!==policy.action||row.effect!==policy.effect||row.legacyScope!==''||row.legacyExtra!==''||row.sourceOrdinal!==null)throw new Error('Authorization policy insert was not applied');
      }
      await this.assertResource(client,subject,resource,desired);
    }
    await this.assertUserPermissionsWritten(client,plan);
    return plan;
  }
  /** @param client 先持exclusive锁的同池事务。 @param subject 固定user subject。 @param resource 已知资源。 @param desired 应有的新差异。 @returns 最终集合与实际库一致，否则让宿主回滚。 */
  private async assertResource(client:SqlTransaction,subject:string,resource:string,desired:OverridePolicy[]):Promise<void>{
    // actual不只核对INSERT rowCount，还检查DELETE被抑制后旧allow/deny是否残留。
    const actual=(await client.query(`SELECT ${fields} FROM authorization_policy_rules WHERE ptype='p' AND subject=$1 AND resource=$2 ORDER BY action,effect`,[subject,resource])).rows as unknown as PolicyRow[];
    if(actual.length!==desired.length||actual.some((row,index)=>row.action!==desired[index].action||row.effect!==desired[index].effect||row.legacyScope!==''||row.legacyExtra!==''||row.sourceOrdinal!==null))throw new Error('Authorization policy replacement was not applied');
  }
  /** @param client 先持exclusive锁的同池事务。 @param userId 目标用户。 @returns 清理已知override后的不可变计划，宿主其余写入后须复核；保留未知资源/非p，不撤凭证。 */
  async clearUserPermissions(client:SqlTransaction,userId:number):Promise<UserPermissionWritePlan>{
    this.assertUserId(userId);await this.assertExclusive(client);
    // resources仅来自固定catalog，绝不把外部文本拼成表/列名。
    const resources=permissionCatalog().map(resource=>resource.resource),subject=`user:${userId}`;
    // 原始rows与plan先于DELETE固定；未知资源/非p行必须原样保持，不能被副作用悄悄改写。
    const rows=await this.readRules(client),plan=this.registerWritePlan(client,userId,rows.filter(row=>row.subject===subject&&(row.ptype!=='p'||!resources.includes(row.resource))));
    await client.query("DELETE FROM authorization_policy_rules WHERE ptype='p' AND subject=$1 AND resource=ANY($2::text[])",[subject,resources]);
    const remaining=(await client.query("SELECT 1 FROM authorization_policy_rules WHERE ptype='p' AND subject=$1 AND resource=ANY($2::text[]) LIMIT 1",[subject,resources])).rows[0];
    if(remaining)throw new Error('Authorization policy clearing was not applied');
    await this.assertUserPermissionsWritten(client,plan);
    return plan;
  }

  /** @param client 当前活动事务。 @param userId 已验证目标。 @param policies DML前计算的完整预期规则。 @returns 冻结副本并绑定当前client，不读取或改变数据库。 */
  private registerWritePlan(client:SqlTransaction,userId:number,policies:readonly PolicyRow[]):UserPermissionWritePlan{
    const plan=Object.freeze({userId,policies:Object.freeze(policies.map(row=>Object.freeze({...row})))});
    this.writePlans.set(plan,client);return plan;
  }
  /**
   * 在规则全部写入及宿主其它副作用后核对目标完整规则集合。
   * @param client 创建计划时同一个活动SqlTransaction，且仍持exclusive策略锁。
   * @param plan replace/clear返回的原不可变计划；不可从HTTP伪造或跨事务复用。
   * @returns 整个目标subject规则与计划一致，无额外写入/锁取得；不一致让宿主整Tx回滚。
   */
  async assertUserPermissionsWritten(client:SqlTransaction,plan:UserPermissionWritePlan):Promise<void>{
    if(this.writePlans.get(plan)!==client)throw new Error('Authorization write plan requires its original transaction');
    await this.assertExclusive(client);
    // actual只读同client终态；canonical保留重复规则与全部原始字段，不拿有效矩阵掩盖未完成的写入。
    const actual=(await client.query(`SELECT ${fields} FROM authorization_policy_rules WHERE subject=$1 ORDER BY id`,[`user:${plan.userId}`])).rows as unknown as PolicyRow[];
    /** @param rows 原始规则集合。 @returns 与行顺序无关、保留重复项和旧scope/source的精确比较文本。 */
    const canonical=(rows:readonly Readonly<PolicyRow>[]):string=>JSON.stringify(rows.map(row=>JSON.stringify([row.ptype,row.subject,row.resource,row.action,row.effect,row.legacyScope,row.legacyExtra,row.sourceOrdinal])).sort());
    if(canonical(actual)!==canonical(plan.policies))throw new Error('Authorization policy final state mismatch');
  }
}
