# 独立部署

此目录用于独立的 Nest API Gateway，不接管已有 Go New API 服务、数据库或站点。Dockerfile 使用 Node.js 24 Alpine 多阶段构建，运行镜像仅包含生产依赖、dist 和 SQL 迁移，并以 `node` 非 root 用户启动。

## 通用 Compose：新建专用数据库

`compose.yaml` 创建独立 PostgreSQL 17、专用数据卷和桥接网络。数据库不发布宿主端口，API 使用内部 `postgres:5432`；API 容器监听 `0.0.0.0:3100`，宿主机只映射 `127.0.0.1:3310`。

在仓库根目录创建不提交的 `.env.deploy`，权限设为 600。以下只是格式，三个必填值不能使用占位符启动：

```dotenv
POSTGRES_PASSWORD=REPLACE_WITH_RANDOM_HEXADECIMAL_PASSWORD
ENCRYPTION_KEY=REPLACE_WITH_64_HEXADECIMAL_CHARACTERS
PUBLIC_ORIGIN=https://api-docs.allstack.me
CHANNEL_ALLOWED_HOSTS=api.openai.com
UPSTREAM_TIMEOUT_MS=60000
```

数据库口令推荐使用密码管理器生成的 64 位随机十六进制。模板将它直接嵌入数据库 URI，其他字符需先处理 URI 编码并相应调整连接配置。`ENCRYPTION_KEY` 必须是 32 随机字节的 64 位十六进制，与数据库备份分开保管；丢失或随意替换会令已有渠道凭证无法解密。`PUBLIC_ORIGIN` 必须精确等于浏览器访问来源，不带路径或尾斜杠；接入独立控制台后据其实际地址配置。

`CHANNEL_ALLOWED_HOSTS` 为逗号分隔的精确主机名，不含协议、端口或路径，不支持通配符。仅在明确需要本地样本时加入 `127.0.0.1` 或 `localhost`。厂商密钥通过登录后的渠道接口录入，不进入镜像或 Compose 文件。

在仓库根目录运行：

```sh
chmod 600 .env.deploy
docker compose --env-file .env.deploy -f deploy/compose.yaml config --quiet
docker compose --env-file .env.deploy -f deploy/compose.yaml up -d --build
docker compose --env-file .env.deploy -f deploy/compose.yaml ps
curl --fail http://127.0.0.1:3310/health/live
curl --fail http://127.0.0.1:3310/docs-json --output openapi.json
```

只用 `config --quiet` 检查配置；完整 `docker compose config` 会展开口令和主密钥，不应输出到共享日志。API 等待 PostgreSQL 的 `pg_isready` 健康检查，再执行迁移并监听。API 健康检查仅表示 HTTP 进程存活，不证明数据库、厂商或计费业务就绪。

按 [接口文档](../docs/api-docs.md) 完成首次初始化与登录。迁移自动执行，已应用迁移不能原地改写；上线前保留数据库备份。`docker compose ... down` 保留数据卷；只有确实打算删除数据库时才加 `-v`。

Compose 语法检查不需要 Docker daemon。当前预览镜像已在服务器真实构建与运行；该通用Compose模板本身完成了静态配置验证，运行时仍需按目标环境确认。

## 当前服务器已有专用数据库

当前预览数据库容器为 `nest-api-gateway-dev-db`，仅在宿主机开放 `127.0.0.1:35439`。不要直接运行完整通用 Compose，以免误建第二套数据库或改变已有专用卷。

2026-11-30 部署前只读核对到的配置如下；执行部署时应重新确认是否已变更：

| 项目 | 位置或配置 |
| --- | --- |
| Caddy 容器 | `miaoma-docs-caddy`，网络 `miaoma-docs_default` |
| Caddy 配置 | `/opt/miaoma-docs/Caddyfile` 只读挂载到 `/etc/caddy/Caddyfile` |
| 数据库网络 | `bridge`与新增专网`nest-api-gateway-dev`，通过容器DNS连接 |
| 数据库数据卷 | `nest-api-gateway-dev-db`，挂载 `/var/lib/postgresql/data` |
| 数据库配置文件 | `/opt/nest-api-gateway-dev/postgres.env`，文件权限 `600`；未在文档中复制内容 |

实际预览已创建独立 user-defined network `nest-api-gateway-dev`，将数据库追加接入并保留原 `bridge`、卷和回环端口。API容器 `nest-api-gateway-dev-api` 同时接入专用数据库网络与 `miaoma-docs_default`；数据库 URI 指向 `nest-api-gateway-dev-db:5432`，数据库名和口令使用已有配置。Caddy没有接入数据库专网。API环境配置位于`/opt/nest-api-gateway-dev/api.env`，初始管理员记录在同目录`admin-credentials.json`，均权限600，不提交仓库。

其他部署方式的连接关系如下：

- API 接入专用数据库 network，通过数据库容器 DNS 的 `5432` 连接；另接入 Caddy 网络。保留 `127.0.0.1:3310:3100` 映射供宿主检查，Docker 中的 Caddy 直接访问 API DNS `3100`。
- Linux 宿主网络模式下，API 使用 `HOST=127.0.0.1`、`PORT=3310`，数据库 URI 指向 `127.0.0.1:35439`，不使用 `-p`。这适合宿主反代，不能把 Docker 内 Caddy 的回环地址当宿主。

部署环境文件独立于源码，仅服务账户可读。复用部署者保存的数据库原口令，不重新生成，也不打印完整 `docker inspect .Config.Env`。网络、容器创建和代理切换由负责部署的流程统一执行。

## Caddy 与文档域名

目标域名为 `api-docs.allstack.me`。将 [Caddyfile.example](Caddyfile.example) 的新增域名块并入现有配置，保留其他站点。示例针对当前 Docker Caddy，使用共享网络内的 `nest-api-gateway-dev-api:3100`；宿主机 Caddy 则使用 `127.0.0.1:3310`。通用 Compose 中 API 的默认服务 DNS 为 `api`，接入其他 Caddy 网络时须提供对应名字或别名，不能直接假定它已有预览容器名。

启用前核对 DNS、证书与 80/443 入口，在 Caddy 配置验证通过后按现有运维方式重载。SSE 及时刷新，不对模型 POST 做重试。3100/3310 和数据库端口无需公开。

配置参考 Docker 官方文档：[变量插值与必填值](https://docs.docker.com/compose/how-tos/environment-variables/variable-interpolation/)、[健康检查与启动顺序](https://docs.docker.com/compose/how-tos/startup-order/)、[PostgreSQL 镜像](https://hub.docker.com/_/postgres)。


## 显式独立任务 Worker

API 的 Compose 环境固定 `TASK_WORKER_ENABLED=false`。需要后台轮询时启用独立服务：

```bash
docker compose --env-file .env -f deploy/compose.yaml --profile worker up -d --build
```

Worker 使用同一镜像、独立数据库与主密钥，无HTTP端口；显式 true 才启动持久队列循环，关闭时停止领取并等待有界在途操作。默认并发1，最多4；多个Worker依靠数据库租约和fencing协调。历史导入任务不会自动生成job或重新执行。产物下载需另配 `TASK_ARTIFACT_ALLOWED_HOSTS` 的精确主机清单；空值拒绝。源码包、API/Worker修订和数据库备份应与每次部署一起保留。


发布源码包后设置`PUBLIC_SOURCE_URL=/source/nest-api-gateway-<revision>.tar.gz`，文档将提供精确本版本源码。独立前端可通过`PUBLIC_FOOTER_HTML`附加前后端下载链接；此部署环境内容追加到原Go Footer后，不改复制库字段，原项目署名仍由前端保留。每次更换版本同时更新后端链接并校验实际下载SHA，缺失包必须404，不能返回SPA HTML。
