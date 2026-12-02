# Benchmarks & Performance Reports (k6)

本目录用于存放 Week 5 全链路压测脚本（`k6`）以及优化前后的硬指标对比：

| 链路场景 | 优化前基线 | 优化后方案 | QPS 提升 | P99 延迟变化 | 核心瓶颈与根因分析 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| C 端活动页 SSR 渲染（缓存瞬时过期） | 待实测（无锁并发查库） | L1 LRU (3s) + L2 Redis Singleflight + L3 静态兜底 | TBD | TBD | TBD |
| 秒杀领券核心接口（1000 VUs 抢 100 张券） | 待实测（MySQL 行锁 `UPDATE stock - 1`） | Idempotency-Key + Redis Lua 原子扣减 + BullMQ 异步落库 | TBD | TBD | TBD |
