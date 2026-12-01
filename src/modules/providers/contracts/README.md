# 适配器契约（预留分层）

本目录目前只有设计说明，没有独立的通用合同源码。当前真实类型分别位于 [ProviderService](../provider.service.ts)、[Relay](../../relay/) 与 [TaskRuntime](../../task-runtime/task-runtime.types.ts)。

后续抽取时需要保留客户端协议、上游模型、取消、超时、usage、输出文件与可能已发送状态；不能把不同厂商能力压缩成无法正确结算的最小字段集合。
