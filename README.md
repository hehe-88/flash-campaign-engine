# Flash Campaign Engine

全栈高并发营销搭建与多级容灾 SSR 秒开引擎（React 18 + Next.js / Node SSR + NestJS + MySQL 8.0 + Redis 7 + BullMQ）。

## 目录结构

```text
flash-campaign-engine/
├── packages/
│   ├── schema-protocol/     # 跨端共享：双向索引扁平树 JSON Schema 协议、Zod 运行时校验、iframe RPC 消息协议
│   ├── ui-materials/        # 双端同构营销物料：零漂移倒计时、秒杀领券按钮、防 CLS 懒加载头图、商品宫格
│   └── tracker-sdk/         # 零依赖端侧 SDK：Web Vitals 采集、IntersectionObserver 真实曝光、sendBeacon 队列上报
├── apps/
│   ├── editor-studio/       # B 端搭建工作台（React 18 + Zustand + Vite）：iframe 沙箱画布、逆向 Patch 撤销重做、AI 生成
│   ├── render-engine/       # C 端秒开渲染引擎（Next.js / Node SSR）：灰度路由、L1 LRU + L2 Singleflight + L3 静态快照降级
│   └── core-server/         # 后端控制面与核心链路（NestJS + Prisma + MySQL + Redis + BullMQ）：版本治理、Lua 原子领券、漏斗聚合
├── benchmarks/              # k6 压测脚本与优化前后性能基线对比
└── docs/
    ├── BLUEPRINT.md         # 系统架构与研发进阶蓝图
    └── ENGINEERING_LOG.md   # 工程决策与踩坑复盘日志（面试弹药库）
```

## 快速启动

```bash
# 1. 安装全仓依赖
pnpm install

# 2. 启动 MySQL 8.0 (3308) 与 Redis 7 (6380)
pnpm infra:up

# 3. 运行 schema-protocol 单元测试
pnpm test:schema

# 4. 全仓 TypeScript 严格类型检查
pnpm typecheck
```
