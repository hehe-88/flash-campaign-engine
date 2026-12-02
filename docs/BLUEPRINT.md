# 全栈高并发营销搭建与 SSR 秒开引擎：研发与高手进阶蓝图

> [!IMPORTANT]
> **项目核心定位**：不做堆砌表单的“玩具级低代码 CRUD”，而是围绕拼多多、字节跳动最看重的 **【复杂前端交互架构 + C 端极致秒开渲染 + 高并发服务端稳定性 + 端到端监控灰度闭环】** 打造一套生产级精悍系统。核心代码约 3000～3500 行，100% 自己掌控设计与实现细节。

---

## 一、 整体系统架构设计

整个系统采用 `pnpm workspace` Monorepo 架构，串联起从 **B 端生产 → 网关灰度 → C 端三级容灾渲染 → 高并发领券交互 → 端侧埋点回流** 的完整闭环：

```mermaid
flowchart TD
    subgraph BEnd["B端：可视化搭建工作台 (React 18 + Vite)"]
        EditorUI["属性面板 / 组件物料库 / AI Schema 生成"]
        HistoryEngine["扁平化状态树 + Patch 增量撤销重做栈"]
        IframeCanvas["移动端视口 iframe 沙箱画布 (postMessage RPC)"]
        EditorUI --> HistoryEngine
        HistoryEngine <--> IframeCanvas
    end

    subgraph ControlPlane["服务端：控制面与高并发核心链路 (NestJS)"]
        ReleaseSvc["版本快照发布 / UID 哈希灰度 / 秒级回滚"]
        CouponGateway["领券网关：幂等校验 + Redis Lua 限流与原子扣减"]
        AsyncWorker["BullMQ 异步消费队列：落库与异常重试补偿"]
        TelemetryAPI["埋点接收聚合服务：性能指标与转化漏斗"]
        CouponGateway --> AsyncWorker
    end

    subgraph CEnd["C端：极致秒开渲染引擎 (Next.js / Node SSR)"]
        GrayRouter["灰度路由中间件 (解析版本指针)"]
        L1Cache["L1：Node 进程内 LRU 短缓存 (TTL 3s 抗瞬时洪峰)"]
        L2Cache["L2：Redis Schema 缓存 (Singleflight 互斥防击穿)"]
        SSRStream["React SSR 直出 + 首屏关键资源注入 + 对时校准"]
        L3Fallback["L3：预渲染纯静态 HTML 快照兜底 (源站故障降级)"]
        GrayRouter --> L1Cache
        L1Cache --> L2Cache
        L2Cache --> SSRStream
        SSRStream -.->|"SSR 超时或异常自动降级"| L3Fallback
    end

    subgraph Storage["存储与消息底座"]
        MySQL[("MySQL 8.0 (页面/版本/优惠券/流水)")]
        Redis[("Redis 7 (多级缓存/Lua库存/PubSub广播/队列)")]
    end

    subgraph SDK["端侧自研轻量 SDK (零依赖)"]
        BeaconSDK["Web Vitals 采集 + IntersectionObserver 曝光 + sendBeacon 批量上报"]
    end

    BEnd -->|"保存草稿 / 发布版本快照"| ReleaseSvc
    ReleaseSvc --> MySQL
    ReleaseSvc -->|"Pub/Sub 广播失效本地 L1 缓存"| Redis
    Redis -.->|"实时同步版本变更"| L1Cache
    CEnd <--> Redis
    AsyncWorker --> MySQL
    CEnd -->|"注入页面运行"| BeaconSDK
    BeaconSDK -->|"批量无损上报"| TelemetryAPI
    BeaconSDK -->|"高并发点击领券"| CouponGateway
```

---

## 二、 Monorepo 工程目录规划

```text
flash-campaign-engine/
├── packages/
│   ├── schema-protocol/     # 跨端共享：组件 JSON Schema 协议、Zod 运行时校验、iframe RPC 消息协议
│   ├── ui-materials/        # 双端同构营销物料：高精度倒计时、秒杀领券按钮、懒加载轮播/头图、商品宫格
│   └── tracker-sdk/         # 自研端侧 SDK：FCP/LCP/CLS 采集、有效曝光判定、sendBeacon 队列缓冲
├── apps/
│   ├── editor-studio/       # B 端搭建器（React 18 + Zustand + Vite）：沙箱画布、撤销重做、AI 生成助手
│   ├── render-engine/       # C 端渲染服务（Next.js / Node SSR）：灰度分流、L1/L2/L3 三级缓存与静态降级
│   └── core-server/         # 后端服务（NestJS + Prisma + MySQL + Redis + BullMQ）：版本治理、高并发领券、看板聚合
└── benchmarks/              # k6 压测脚本与优化前后对比报告（直接产出简历硬指标）
```

---

## 三、 五大核心攻坚模块（手写红线 vs AI 辅助边界）

### 模块 1：iframe 沙箱隔离画布与 O(1) 状态引擎（前端架构深度）
* **你必须亲手写的核心**：
  1. **双向索引扁平化节点存储**：用 `Record<NodeId, ComponentNode>` + `rootId`（节点内维护 `parentId` 与 `childrenIds`）代替深层嵌套 JSON 树。
  2. **基于逆向 Patch 的 Undo/Redo 栈**：记录每次变更的增量指令（`add_node | remove_node | update_props | move_node`），限制最大历史步数并支持操作合并。
  3. **跨窗口 `postMessage` RPC 封装**：实现 Promise 化的请求-响应通信、拖拽落点坐标换算、选中组件高亮包围盒实时跟随滚动同步。
  4. **AI 流式生成活动页**：后端流式返回 JSON，前端状态机校验合法性并实时渲染组件。

### 模块 2：C 端三级缓存 SSR 秒开与静态兜底引擎（全栈性能深度）
* **你必须亲手写的核心**：
  1. **L1 进程内 LRU 缓存 + Redis Pub/Sub 失效同步**
  2. **L2 Redis 缓存与 Singleflight（请求合并防击穿）**
  3. **L3 静态 HTML 快照降级**（`X-Render-Mode: fallback-static`）
  4. **零漂移倒计时组件**（`serverNow` 首屏对时 + `performance.now()` + `visibilitychange` 唤醒校准）

### 模块 3：高并发领券防超卖与异步削峰链路（后端硬核深度）
* **你必须亲手写的核心**：
  1. **接口幂等防重**（`Idempotency-Key` + Redis `SET NX EX`）
  2. **Redis + Lua 原子脚本**（防一人多领 + 防超卖原子扣减）
  3. **BullMQ 异步削峰落库 + `(coupon_id, user_id)` 联合唯一索引兜底**

### 模块 4：版本快照、UID 灰度分流与秒级回滚（稳定性治理）
* **你必须亲手写的核心**：
  * `pages` 与 `page_releases` 快照分离 + 一致性哈希取模 100 稳定分流。

### 模块 5：零依赖端侧性能与有效曝光 SDK（数据闭环）
* **你必须亲手写的核心**：
  * `PerformanceObserver` Web Vitals + `IntersectionObserver`（面积 >= 50% 且停留 >= 500ms）真实有效曝光 + `sendBeacon` 批量队列上报。

---

## 四、 核心数据库表精简设计（MySQL 8.0）

| 表名 | 核心职责 | 关键字段与索引设计亮点 |
| :--- | :--- | :--- |
| `pages` | 活动页主表与流量指针 | `id`, `slug` (唯一索引), `draft_schema` (JSON), `active_release_id`, `gray_release_id`, `gray_ratio` (0-100) |
| `page_releases` | 不可变发布历史快照 | `id`, `page_id`, `version_num`, `schema_snapshot` (JSON), `static_html_path`, 联合唯一索引 `(page_id, version_num)` |
| `coupons` | 营销券库存配置 | `id`, `page_id`, `total_stock`, `remaining_stock`, `per_user_limit`, `start_at`, `end_at` |
| `coupon_claims` | 领券核销流水表 | `id`, `coupon_id`, `user_id`, `idempotency_key`, `created_at`；联合唯一索引 `uk_coupon_user (coupon_id, user_id)` 防重兜底 |
| `telemetry_events` | 性能与漏斗埋点明细/聚合 | `id`, `page_id`, `release_id`, `event_type` (pv/expose/click/claim/vitals), `metrics_json`, 复合索引 `(page_id, release_id, event_type, created_at)` |
