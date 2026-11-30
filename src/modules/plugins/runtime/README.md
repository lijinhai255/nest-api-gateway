# 插件解释器生命周期

`PluginEngineService.execute`保留一次性stdin执行，供检查与请求阶段使用。`openSession(signal?)`供同一回复复用Node子进程和已加载WASM，第一次真正hook调用才启动。每个RPC仍调用`executeIsolated`新建并销毁QuickJS runtime/context；源码、全局、模块对象、关键词和配置不跨调用共享。

父进程只接受匹配序号的一个NDJSON结果。一次仅一个在途RPC，超出并发明确503；非法JSON/序号串线/多余结果、进程退出或输入输出错误关闭整个会话。合法hook执行故障只返回去敏失败，下一RPC使用全新上下文。没有自动重启或重试。

- 所有一次性执行和回复会话共享每服务实例最多4个子进程；会话在OS close事件之后只归还一次槽。
- 首个实际reply调用起最长60秒（含等待上游），单RPC5秒父进程watchdog，QuickJS 500ms计算期限、32MiB堆、256KiB栈。
- 源码8MiB、含协议封套的RPC输入12MiB、结果4MiB；子进程V8 old-space96MiB。输入只能JSON，不提供Node对象、模块、网络、文件、eval/Function或异步Promise宿主。
- 子进程环境只有LANG，不继承DATABASE_URL、ENCRYPTION_KEY或凭证。原始插件异常不写stderr或外部错误。
- 客户端/策略取消立即SIGKILL并拒绝等待RPC；Relay与dryrun在finally等待`close`。空计划无子进程，无槽占用。

验证使用本地HTTP及独立随机PG schema。200个reply调用固定样本中，旧逐次spawn约10.29秒，新同PID约0.14秒；这是局部样本，不是生产吞吐承诺。512MiB/0.8CPU独立容器四会话4MiB临时字符串样本4/4成功、峰值约156MiB；20MiB压力全部有界失败、峰值约224MiB，均无OOM。它们不是生产吞吐或恶意插件多租户安全审计。

解释器API依据：[官方QuickJS文档](https://github.com/justjake/quickjs-emscripten)。WASM加载单例不等于上下文复用，后者在每RPC结束时显式销毁。
