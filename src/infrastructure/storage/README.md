# 对象存储基础设施（预留）

本目录目前没有对象存储客户端、上传或永久结果存储实现。当前已支持任务的产物由 [TaskArtifactsService](../../modules/task-runtime/task-artifacts.service.ts) 做受控访问，不能把供应商临时地址当作永久文件记录。

后续接入对象存储时需补充存储生命周期、owner 授权、下载访问与清理策略。
