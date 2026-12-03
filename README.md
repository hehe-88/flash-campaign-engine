# Flash Campaign Engine

全栈高并发营销搭建与多级容灾 SSR 秒开引擎（React 18 + Node SSR + NestJS + Prisma + MySQL 8.0 + Redis 7 + BullMQ）。

## 核心服务端口一览

| 服务模块 | 默认端口 | 访问地址与说明 |
| :--- | :--- | :--- |
| **B 端可视化搭建工作台** (`@flash/editor-studio`) | `5188` | `http://localhost:5188`（三栏沙箱画布、逆向 Patch 撤销重做、AI 流式生成、灰度回滚与漏斗看板） |
| **C 端三级缓存 SSR 引擎** (`@flash/render-engine`) | `3000` | `http://localhost:3000/p/ny-2026`（L1 LRU + L2 Singleflight + L3 静态容灾 `?simulate_fault=1`） |
| **后端控制面与高并发网关** (`@flash/core-server`) | `4000` | `http://localhost:4000/api/pages/ny-2026`（快照发布、Lua 秒杀领券、BullMQ 削峰、埋点聚合） |
| **MySQL 8.0 / Redis 7** (`docker-compose.yml`) | `3308` / `6380` | 独立端口映射避免冲突，Redis 启用 `volatile-lru` 保护优惠券库存 Key |

## 快速启动与验证命令

```bash
# 1. 启动存储底座 (MySQL 8.0 + Redis 7)
pnpm infra:up

# 2. 同步数据库表结构
pnpm --filter @flash/core-server db:push

# 3. 并行启动全栈三端开发服务 (4000 / 3000 / 5188)
pnpm dev

# 4. 运行全仓严格类型检查与全部 34 项单元测试
pnpm typecheck && pnpm test

# 5. 运行全链路高并发秒杀与 SSR Singleflight 实测压测
pnpm bench
```
