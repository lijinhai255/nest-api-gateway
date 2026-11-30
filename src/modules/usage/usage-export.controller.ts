import {Controller,ForbiddenException,Get,Query,Req,Res} from '@nestjs/common';
import {ApiBearerAuth,ApiOperation,ApiProduces,ApiTags} from '@nestjs/swagger';
import type {Request,Response} from 'express';
import {AuthService} from '../auth/auth.service.js';
import {UsageService} from './usage.service.js';
import {LogExportPolicyFailure} from './usage-export.types.js';
/** Go逐行NDJSON导出；只有最后成功信封才能证明导出完整。 */
@Controller('api/log') @ApiTags('Usage export') @ApiBearerAuth('session')
export class UsageExportController{
 /** @param auth 实时浏览器/PAT授权。 @param usage 共享Go筛选、字段投影和只读cursor。 */
 constructor(private readonly auth:AuthService,private readonly usage:UsageService){}
 /**
  * 输出本人/管理员可见日志，断开时取消读取并释放数据库资源，不伪造完成标记。
  * @param req 固定路由及已认证actor；查询不能选择他人身份。
  * @param res NDJSON与背压出口。
  * @param query 原Go筛选，p/page_size不限制导出。
  * @returns 完整日志与末行信封，或未开始时正常Go业务失败；不发送原始驱动异常。
  */
 @Get(['export','self/export']) @ApiProduces('application/x-ndjson') @ApiOperation({summary:'逐行导出Go日志，末行返回完整行数'})
 async export(@Req()req:Request,@Res()res:Response,@Query()query:Record<string,string>):Promise<void>{
  // identity/ownerId只由服务端身份和已匹配self路由决定，role10才允许全站。
  // self仅由匹配路径决定；第一次认证即执行正确角色门，避免scope先拒绝低角色。
  const self=req.path.split('/').includes('self');
  const identity=await this.auth.requireUser(req,self?1:10),ownerId=self?identity.user.id:undefined;
  if(ownerId===undefined&&identity.user.role<10)throw new ForbiddenException('Administrator permission required');
  const abort=new AbortController();
  /** @returns 只在客户端提前关闭时中断读取，正常res.end不变成取消。 */
  const closed=()=>{if(!res.writableFinished)abort.abort();};res.once('close',closed);req.once('aborted',closed);
  // 认证期间可能已断开，close事件不能补发；立即对当前状态补分类，不能进入cursor/drain等待。
  if(req.aborted||res.destroyed||res.writableEnded)abort.abort();
  /** @param row 已按真实身份投影的日志或服务器末行信封。 @returns 数据交给HTTP缓冲并处理背压；关闭立即拒绝。 */
  const write=async(row:Record<string,unknown>):Promise<void>=>{
   if(res.destroyed||res.writableEnded)abort.abort();abort.signal.throwIfAborted();if(res.write(JSON.stringify(row)+'\n'))return;
   await new Promise<void>((resolve,reject)=>{
    /** @returns 清理本次背压监听，防止长导出积累回调。 */
    const cleanup=()=>{res.off('drain',drained);abort.signal.removeEventListener('abort',cancelled);};
    /** @returns 缓冲恢复后允许读取下一行。 */
    const drained=()=>{cleanup();resolve();};
    /** @returns 客户端取消后拒绝，不继续持有cursor。 */
    const cancelled=()=>{cleanup();reject(abort.signal.reason);};res.once('drain',drained);abort.signal.addEventListener('abort',cancelled,{once:true});if(abort.signal.aborted)cancelled();
   });
  };
  try{
   if(abort.signal.aborted)return;
   const count=await this.usage.exportLogs({actorId:identity.user.id,ownerId,role:identity.user.role,query,signal:abort.signal,onStart:()=>{res.status(200);res.setHeader('Content-Type','application/x-ndjson; charset=utf-8');res.setHeader('Cache-Control','no-store');res.setHeader('X-Accel-Buffering','no');res.flushHeaders();},write});
   await write({success:true,message:'',data:{count}});res.end();
  }catch(error){
   if(abort.signal.aborted||res.destroyed)return;
   if(!res.headersSent){if(error instanceof LogExportPolicyFailure){res.status(200).json(error.envelope());return;}throw error;}
   try{await write(new LogExportPolicyFailure('Failed to export logs').envelope());res.end();}catch{/* 客户端中断不能再追加任何完成/失败标记。 */}
  }finally{res.off('close',closed);req.off('aborted',closed);}
 }
}
