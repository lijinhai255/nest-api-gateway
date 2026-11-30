import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { setTimeout as pause } from 'node:timers/promises';
import { TaskJobsService } from './task-jobs.service.js';

/** 显式启用的持久任务消费者；API进程默认关闭，多个worker依赖PG租约/fencing共享队列。 */
@Injectable()
export class TaskWorkerService implements OnApplicationBootstrap, OnModuleDestroy {
 /** stopping只中断空闲等待；已进入一次性POST必须等有界响应完成或落pending，不能重新派发。 */ private readonly stopping = new AbortController();
 /** loops保存最多4个消费者的生命周期，关闭模块时逐个等待其安全收尾。 */ private loops: Promise<void>[] = [];
 /** logger仅记录去敏状态，绝不输出插件异常/请求体/连接字符串。 */ private readonly logger = new Logger(TaskWorkerService.name);
 /** @param jobs 唯一durable领取/资金终结入口。 */ constructor(private readonly jobs: TaskJobsService) {}
 /** @returns 显式TASK_WORKER_ENABLED=true时启动1..4个消费者；非法并发配置拒绝启动。 */
 onApplicationBootstrap(): void { if (process.env.TASK_WORKER_ENABLED !== 'true') return; const configured = process.env.TASK_WORKER_CONCURRENCY ?? '1'; if (!/^[1-4]$/u.test(configured)) throw new Error('TASK_WORKER_CONCURRENCY must be 1..4'); if (this.loops.length) return; this.loops = Array.from({ length: Number(configured) }, () => this.consume()); }
 /** @returns 连续领取真实任务；空闲/异常退避1秒，异常不回显且不自动重发已提交POST。 */
 private async consume(): Promise<void> { while (!this.stopping.signal.aborted) { let processed = false; try { processed = await this.jobs.processOne(); } catch { this.logger.warn('Task queue iteration failed; durable state retained for recovery'); } if (!processed && !this.stopping.signal.aborted) await pause(1000, undefined, { signal: this.stopping.signal }).catch(() => undefined); } }
 /** @returns 停止新领取、唤醒空闲循环并等待当前有界HTTP/数据库事务结束。 */
 async onModuleDestroy(): Promise<void> { this.stopping.abort(); await Promise.all(this.loops); }
}
