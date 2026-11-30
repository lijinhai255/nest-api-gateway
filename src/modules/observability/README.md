# 性能指标与系统节点信息

此模块实现五个真实读接口，root 需把 ObservabilityModule 装配到 AppModule：

- `GET /api/perf-metrics/summary?hours=&recent_model=`：当前 pricing requireAuth=true，要求会话；按当前唯一可用 default 组聚合全站样本，不是用户个人消费。
- `GET /api/perf-metrics?model=&hours=&group=`：精确模型及可用组过滤；未授权组无样本。
- `GET /api/data/perf-metrics/summary`：管理员（role>=10）全站摘要。
- `GET /api/system-info/sync`、`GET /api/system-info/instances`：root专用，返回真实当前单节点，不虚构远程实例/任务队列/同步主题。

对照原Go `controller/perf_metrics.go`、`pkg/perf_metrics/{types,metrics}.go`、`controller/system_info.go`、`service/{node_sync,system_instance}.go` 和 `router/api-router.go` 实现字段与权限。窗口为当前残缺小时加之前完整小时；非法/非正hours回24，最大720。summary无样本为null、series/groups/models为空数组，不填补缺失小时或伪造100%成功率。summary/model的成功率和TPS取两位小数，平均延迟整数截断；明细组/桶沿用Go原始比例。series_schema保持原Go标识。recent_model最多50个，按最近7天最后24个非空小时扩展被请求模型的汇总；模型按请求数降序，平局按名称确定性排序。request_count在Go ModelSummary被json:-隐藏，因此HTTP不额外添加该字段。

**数据来源有意明确：** 指标查询的是独立Nest PostgreSQL的usage_logs与billing_ledger，不是Go Redis热桶。Go用户/渠道快照不能带来Go端的实时性能数据。原summary/detail契约没有耗时分位字段，服务内`latencyPercentiles(hours?)`提供实际PG p50/p95/p99，空样本分位为null，不污染Go响应。

## 真实测量记录

007-observability.sql只新增三个可空列，不回填编造历史：

- `perf_outcome`: success / failure / ignored。完整成功、真实上游错误、取消/业务拒绝三种事实分开，不能仅靠账务pending/refunded推断健康失败。
- `ttft_ms`: 首内容响应延迟毫秒；未知NULL。
- `generation_ms`: 实际生成时长毫秒；未知NULL。非流历史记录可以使用完整耗时，流式不能用完整延迟伪装已知生成时间。

`PerformanceService.recordPerformance(requestId,{outcome,ttftMs?,generationMs?})`只在日志已存在且从未记录测量时写一次，重复或不存在返回false，不改财务状态/余额。Relay应在Billing.finalize完成日志落库后调用；RelayModule如需注入须imports ObservabilityModule。出站前断开/生成中客户端取消/业务拒绝标记ignored，真实上游失败标记failure，完整成功标记success。首实际内容块采样TTFT，生成时间从该块到结束；没有测量时省略，不传虚假零。历史仅settled+type2能确定success；其它未知历史不进入健康分母。Go TTFT/TPS无测量时按原数值协议返回0，summary:null仍准确区分完全无样本。

## 单节点信息

NODE_NAME有效时使用Go的manual来源；否则使用稳定主机名及hostname来源，建议部署显式配置。DEPLOYMENT_REVISION仅接受版本标识格式；缺省读取应用package版本。runtime保留Go字段名但extra明确Node引擎/真实Node版本/单实例/未配置队列。CPU是两次OS计数的采样差，内存/存储为OS实测；不导出环境字典、连接URL、密钥或本地路径。topics:[]表示没有注册分布式同步主题，不表示多节点全部同步成功。

测试先复现缺失路由404!=401，再在随机schema运行真实PG聚合/过滤/排序/空样本/recent_model/proof权限/测量幂等/资源去敏契约样本。当前全站仅default组；后续增加组能力时必须同时扩展真实样本组记录和allowedGroups，不能取消分组隔离。
