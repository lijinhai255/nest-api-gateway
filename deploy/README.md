# 部署配置

API 与 Worker 使用同一构建产物、不同启动命令。PostgreSQL、Redis、对象存储使用独立连接配置；连接接入后再增加 Compose 与镜像配置。
