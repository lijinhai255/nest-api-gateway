import { Injectable } from '@nestjs/common';
import { hostname, cpus, totalmem, freemem } from 'node:os';
import { readFile, statfs } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';

/** 本机运行时信息；不读取任意环境清单或数据库连接配置。 */
@Injectable()
export class SystemInfoService {
  /** startedAt 是本 Node 进程启动 Unix 秒，不随 HTTP 调用变化。 */
  private readonly startedAt = Math.floor(Date.now() / 1000 - process.uptime());
  /** hostName 来自操作系统，不冒充其它注册节点。 */
  private readonly hostName = hostname();
  /** configuredNode 仅使用明确的节点名称环境项，非法值不回显。 */
  private readonly configuredNode = /^[A-Za-z\d._:-]{1,128}$/u.test(process.env.NODE_NAME ?? '') ? process.env.NODE_NAME : undefined;
  /** nodeName 在当前主机/明确节点配置下稳定，避免每次请求随机生成。 */
  private readonly nodeName = this.configuredNode ?? this.hostName;

  /**
   * 返回真实单节点同步状态；没有跨节点同步主题，不能伪造全部同步成功。
   * @returns 原 Go topics/nodes 结构，topics为空是当前没有注册同步主题。
   */
  sync() { return { topics: [], nodes: [{ node_name: this.nodeName, online: true, topics: {} }] }; }

  /**
   * 读取主机 CPU 时间计数，用两次实际计数差估计采样区间负载。
   * @returns idle/total 为所有逻辑核累计毫秒；不包含任何身份或密钥。
   */
  private cpuTimes() {
    return cpus().reduce((sum, cpu) => ({ idle: sum.idle + cpu.times.idle, total: sum.total + Object.values(cpu.times).reduce((a, b) => a + b, 0) }), { idle: 0, total: 0 });
  }

  /**
   * 按 Go SystemInstanceResponse 返回真实本机快照，不创建远程实例或队列消费者。
   * @returns 一个在线实例；CPU/内存/存储取自本机实测，部署版本仅使用允许的revision项。
   * @throws OS 无法提供资源或本地包版本时抛出，不伪造资源数值。
   */
  async instances() {
    // before/after 为独立采样，无需共享可变计数，避免并发请求互相重置基线。
    const before = this.cpuTimes();
    await setTimeout(50);
    const after = this.cpuTimes();
    // disk/manifest 仅用于总量和应用版本，绝不返回本地路径或 package 全文。
    const disk = await statfs(process.cwd());
    const manifest = JSON.parse(await readFile('package.json', 'utf8')) as { version: string };
    const totalBytes = disk.blocks * disk.bsize;
    const freeBytes = disk.bavail * disk.bsize;
    const usedBytes = totalBytes - freeBytes;
    const cpuTotal = after.total - before.total;
    // revision 仅接受版本标识格式，防止误配置时把任意环境文本回显。
    const revision = /^[A-Za-z\d._-]{1,128}$/u.test(process.env.DEPLOYMENT_REVISION ?? '') ? process.env.DEPLOYMENT_REVISION : manifest.version;
    const now = Math.floor(Date.now() / 1000);
    return [{ node_name: this.nodeName, status: 'online', stale_after_seconds: 90, started_at: this.startedAt, last_seen_at: now, info: {
      schema_version: 1,
      node: { name: this.nodeName, source: this.configuredNode ? 'manual' : 'hostname', manually_configured: Boolean(this.configuredNode), should_configure_manually: !this.configuredNode },
      role: { is_master: false },
      runtime: { version: revision, goos: process.platform === 'win32' ? 'windows' : process.platform, goarch: process.arch === 'x64' ? 'amd64' : process.arch === 'arm64' ? 'arm64' : process.arch, started_at: this.startedAt },
      host: { hostname: this.hostName },
      resources: { cpu: cpuTotal > 0 ? { usage_percent: Math.max(0, Math.min(100, (1 - (after.idle - before.idle) / cpuTotal) * 100)) } : {}, memory: { usage_percent: (1 - freemem() / totalmem()) * 100 }, storage: { total_bytes: totalBytes, used_bytes: usedBytes, free_bytes: freeBytes, used_percent: totalBytes > 0 ? usedBytes / totalBytes * 100 : 0 } },
      extra: { engine: 'node', node_version: process.version, single_instance: true, queue_configured: false },
    } }];
  }
}
