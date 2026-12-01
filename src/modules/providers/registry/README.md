# 适配器注册（预留分层）

本目录目前只有设计说明，没有独立的适配器注册表实现。

当前文本协议分派在 [ProviderService](../provider.service.ts)；插件工厂与实际宿主判定在 [PluginRegistryService](../../plugins/plugin-registry.service.ts)。只有真实注册、已支持目标协议并通过准入的能力才可执行。未来可按需要抽取注册表，不能将此目录存在视为所有厂商已经接入。
