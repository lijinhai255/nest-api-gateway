# syntax=docker/dockerfile:1

# build 只安装锁定依赖并编译，不接收数据库或厂商凭证。
FROM node:24.21.0-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY nest-cli.json tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

# production-dependencies 不将 CLI 和测试工具带入运行镜像。
FROM node:24.21.0-bookworm-slim AS production-dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

# runtime 仅包含生产依赖、入口和 SQL 迁移，使用非 root 用户。
FROM node:24.21.0-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3100
COPY --from=production-dependencies --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json LICENSE NOTICE ./
COPY --chown=node:node database/migrations ./database/migrations
USER node
EXPOSE 3100
CMD ["node", "dist/main.js"]
