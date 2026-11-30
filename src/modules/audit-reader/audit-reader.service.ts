import {ForbiddenException,Injectable,InternalServerErrorException} from '@nestjs/common';
import type {Request} from 'express';
import {DatabaseService} from '../../infrastructure/database/database.service.js';
import {AuthService} from '../auth/auth.service.js';
import {AuthorizationService} from '../authorization/authorization.service.js';
import {AuditFilterError,parseAuditFilter} from '../audit-storage/audit.protocol.js';
import {buildAuditReadQuery,projectAuditPage} from './audit-reader.query.js';

/** 独立审计读取宿主；不写日志、不导入归档、不按当前owner角色重分类历史事件。 */
@Injectable()
export class AuditReaderService {
  /** @param database 唯一DataSource。 @param auth 当前浏览器/PAT凭证与锁内重验。 @param authorization 同池策略锁与资源规则。 */
  constructor(private readonly database:DatabaseService,private readonly auth:AuthService,private readonly authorization:AuthorizationService){}

  /** @param role 入口或锁内当前服务器角色。 @param self true为Go UserAuth min1，false为AdminAuth min10。 @returns 角色成立；不足抛Go带稳定Auth码的403，与资源矩阵无code拒绝分开。 */
  private assertRole(role:number,self:boolean):void{
    if(role<(self?1:10))throw new ForbiddenException({success:false,message:'Unauthorized, insufficient privileges',code:'AUTH_INSUFFICIENT_PRIVILEGE'});
  }

  /**
   * 在同一默认RC事务完成策略/actor检查，再参数化读取整页。
   * @param req Express真实请求，Auth按静态路由执行PAT scope；不接收客户端viewer/owner。
   * @param query 原查询对象，只由Root纯协议解析已知过滤器。
   * @param self true仅由/self控制器传入，固定当前owner并使用self metadata；false为Admin audit.read。
   * @returns Go成功分页或200参数错误信封；权限/认证异常不被参数错误掩盖。
   * @throws 当前凭证失效401、角色/权限403；SQL/metadata失败固定500，不返回部分页。
   */
  async read(req:Request,query:Readonly<Record<string,unknown>>,self:boolean){
    // identity仅作为入口快照；当前角色仍须在策略锁之后重新取真实用户/凭证锁验证。
    const identity=await this.auth.requireUser(req,self?1:10);
    this.assertRole(identity.user.role,self);
    return this.database.transaction(async client=>{
      await this.authorization.lockPolicy(client,'shared');
      const actor=await this.auth.assertSecurityActor(client,identity);
      // id/role只来自Auth锁内行，不能用入口投影/外部query替换当前事实。
      const id=Number(actor.id),role=Number(actor.role);
      this.assertRole(role,self);
      await this.authorization.assertPermissions(client,{id,role},self?[]:[{resource:'audit',action:'read'}]);
      // filter在所有身份/资源门槛之后解析；self owner来自本次锁内真实id。
      let filter;
      try{filter=parseAuditFilter(query,self?id:null);}catch(error){if(error instanceof AuditFilterError)return{success:false,message:error.message};throw error;}
      try{
        const plan=buildAuditReadQuery(filter,role),result=await client.query(plan.sql,plan.params);
        return{success:true,message:'',data:projectAuditPage(result.rows,filter,{viewerRole:role,selfUserId:self?id:null})};
      }catch{throw new InternalServerErrorException('Unable to read audit logs');}
    });
  }
}
