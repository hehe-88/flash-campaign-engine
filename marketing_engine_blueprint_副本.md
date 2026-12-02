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

摒弃冗余后台模块，聚焦高含金量代码：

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

为了彻底告别“半桶水”同时保证开发效率，严格按以下边界分工：

### 模块 1：iframe 沙箱隔离画布与 O(1) 状态引擎（前端架构深度）
* **为什么不直接渲染在同页面**：直接挂载会导致后台 Tailwind/CSS 污染移动端样式，且无法模拟真实的移动端 `vw/rem` 视口与安全区。
* **你必须亲手写的核心**：
  1. **扁平化节点存储**：用 `Record<NodeId, ComponentNode>` + `rootIds` 代替深层嵌套 JSON 树，避免每次修改组件属性时深层递归克隆导致画布卡顿。
  2. **基于逆向 Patch 的 Undo/Redo 栈**：记录每次变更的增量指令（`op: 'updateProps' | 'move' | 'add'`, `prev`, `next`），限制最大历史步数并支持操作合并（如连续输入文字防抖合并为一步历史）。
  3. **跨窗口 `postMessage` RPC 封装**：实现 Promise 化的请求-响应通信、拖拽落点坐标换算、选中组件高亮包围盒（Bounding Box）实时跟随滚动同步。
  4. **AI 流式生成活动页（加分亮点）**：输入“帮我生成一个数码年货节会场，含倒计时和两档满减券”，后端流式返回 JSON，前端用状态机校验合法性并实时在画布上逐个渲染出组件。
* **交给 AI 提效的部分**：右侧属性配置表单的基础输入框 UI、活动列表管理页布局。
* **顺带吃透的底层原理**：浏览器同源策略与跨窗口通信机制、React 渲染重绘边界控制（`memo` / Zustand selector 精准订阅）、垃圾回收与闭包内存泄漏排查。

### 模块 2：C 端三级缓存 SSR 秒开与静态兜底引擎（全栈性能深度）
* **你必须亲手写的核心**：
  1. **L1 进程内 LRU 缓存 + Redis Pub/Sub 失效同步**：手写或集成轻量 LRU，设置 3～5 秒短 TTL 扛住活动开始第一秒的瞬时洪峰；当后台执行“紧急回滚”时，通过 Redis `PUBLISH` 通知所有渲染节点毫秒级清空对应页面的 L1 缓存。
  2. **L2 Redis 缓存与 Singleflight（请求合并防击穿）**：当缓存过期瞬间有 1000 个并发请求同时打进来，在 Node 层用 `Map<key, Promise>` 合并同 key 查询（加上 Redis 分布式互斥锁），确保只有 1 个请求回源查库，其余 999 个复用同一个 Promise 结果。
  3. **L3 静态 HTML 快照降级**：每次发布活动版本时，异步抓取一份纯静态 HTML 落盘；当 SSR 渲染超时（如 > 800ms）或 Redis/MySQL 连接异常时，中间件捕获错误直接返回静态快照并打上降级响应头 `X-Render-Mode: fallback-static`。
  4. **高难度营销物料细节（联动你的实习经历）**：
     * **零漂移倒计时组件**：SSR 首屏注入 `serverNow`，端侧记录 `offset = serverNow - Date.now()`，并用 `performance.now()` 配合 `visibilitychange` 解决手机锁屏切后台导致的倒计时慢半拍问题。
* **顺带吃透的底层原理**：HTTP 缓存体系（`Cache-Control`、`ETag`、`Stale-While-Revalidate`）、React SSR 流式渲染与 Hydration 水合不匹配（Hydration Mismatch，典型如服务端与客户端时间戳不一致）的根因与解法、Node.js 事件循环阻塞排查。

### 模块 3：高并发领券防超卖与异步削峰链路（后端硬核深度）
* **你必须亲手写的核心**：
  1. **接口幂等防重**：前端按钮 Pending 态锁定 + 请求头携带 `Idempotency-Key`，后端 Redis `SET key 1 NX EX 60` 拦截弱网重试。
  2. **Redis + Lua 原子脚本（限流 + 防超卖）**：亲手编写 Lua 脚本，在一个原子操作内完成：① 校验用户是否在已领集合 `SISMEMBER`；② 校验剩余库存 `GET > 0`；③ 扣减库存 `DECR` 并写入已领集合 `SADD`。杜绝并发下的“超卖”和“一人多领”。
  3. **BullMQ 异步削峰落库 + 唯一索引兜底**：Redis 扣减成功后立即向前端返回“领取成功”（耗时 < 10ms），同时投递消息到队列，Worker 异步写入 MySQL `coupon_claims` 表（建 `(coupon_id, user_id)` 联合唯一索引做最终一致性兜底，消费失败指数退避重试）。
* **交给 AI 提效的部分**：优惠券后台创建表单、Swagger 接口文档注解。
* **顺带吃透的底层原理**：MySQL InnoDB 索引结构（B+树、聚簇索引与回表、最左前缀原则）、事务隔离级别与行锁竞争（亲自对比“直接 `UPDATE stock = stock - 1 WHERE stock > 0` 行锁排队”与“Redis Lua + 异步落库”的压测差距）、Redis 单线程为何快及 Lua 原子性边界。

### 模块 4：版本快照、UID 灰度分流与秒级回滚（稳定性治理）
* **你必须亲手写的核心**：
  * 表结构分离：`pages`（页面元数据与当前生效/灰度指针）与 `page_releases`（不可变的历史版本 Schema 快照）。
  * 灰度分流算法：根据 Cookie/设备 ID 做一致性哈希（如 MurmurHash / CRC32 取模 100），稳定将指定比例流量路由到灰度版本（保证同一用户刷新页面不会在两个版本间反复横跳）。

### 模块 5：零依赖端侧性能与有效曝光 SDK（数据闭环）
* **你必须亲手写的核心**：
  * 利用 `PerformanceObserver` 采集真实 `LCP`、`FCP`、`CLS` 与首字节时间 `TTFB`。
  * 基于全局共享 `IntersectionObserver` + 定时器实现**真实有效曝光**（组件进入视口面积 >= 50% 且持续停留 >= 500ms 才触发一次曝光，滑动一闪而过不计入）。
  * 内存队列攒批（满 10 条或每隔 5 秒）+ 页面 `visibilitychange === 'hidden'` 时调用 `navigator.sendBeacon` 无损发送。

---

## 四、 核心数据库表精简设计（MySQL 8.0）

只需 5 张核心表即可撑起全部高含金量场景，每张表都有明确的索引设计考究：

| 表名 | 核心职责 | 关键字段与索引设计亮点 |
| :--- | :--- | :--- |
| `pages` | 活动页主表与流量指针 | `id`, `slug` (唯一索引), `draft_schema` (JSON), `active_release_id`, `gray_release_id`, `gray_ratio` (0-100) |
| `page_releases` | 不可变发布历史快照 | `id`, `page_id`, `version_num`, `schema_snapshot` (JSON), `static_html_path`, 联合唯一索引 `(page_id, version_num)` |
| `coupons` | 营销券库存配置 | `id`, `page_id`, `total_stock`, `remaining_stock`, `per_user_limit`, `start_at`, `end_at` |
| `coupon_claims` | 领券核销流水表 | `id`, `coupon_id`, `user_id`, `idempotency_key`, `created_at`；联合唯一索引 `uk_coupon_user (coupon_id, user_id)` 防重兜底 |
| `telemetry_events` | 性能与漏斗埋点明细/聚合 | `id`, `page_id`, `release_id`, `event_type` (pv/expose/click/claim/vitals), `metrics_json`, 复合索引 `(page_id, release_id, event_type, created_at)` |

---

## 五、 6 周实战排期（兼顾项目深度与算法手感）

> [!TIP]
> **每日固定作息建议**：每天先雷打不动花 **45～60 分钟** 刷 1～2 道进阶算法题或手写题（趁脑子最清醒时练白板手感），随后投入 **3～4 小时** 推进项目研发与底层复盘。

* **Week 1：底座唤醒 + Monorepo 初始化 + 协议与数据库建模**
  * 快速过一遍 NestJS 核心机制、Prisma/MySQL 索引与 Redis 命令；搭好 `pnpm` Monorepo 与 Docker（MySQL 8 + Redis 7）；亲手定义 `schema-protocol` 与 5 张数据库表。
* **Week 2：攻坚模块 1（B 端沙箱画布 + 扁平状态引擎 + Undo/Redo）**
  * 打通编辑器与 `iframe` 画布的 RPC 通信、实现 4 个核心营销物料（倒计时、领券按钮、懒加载大图、商品列表）及增量历史栈。
* **Week 3：攻坚模块 4 & 2（版本发布灰度 + C 端三级缓存 SSR 与静态降级）**
  * 实现发布快照与灰度路由，手写 L1 LRU + L2 Singleflight Redis + L3 静态兜底渲染管线，解决 SSR 水合时间不一致问题。
* **Week 4：攻坚模块 3（高并发领券 Lua 原子扣减 + BullMQ 异步削峰）**
  * 手写 Redis Lua 库存与限流脚本，接入 BullMQ 异步落库与失败重试。
* **Week 5：攻坚模块 5 + AI Schema 生成助手 + 全链路压测调优**
  * 手写 300 行 `tracker-sdk` 完成灰度漏斗看板；接入流式 AI 生成活动页 Schema；用 `k6` 对 SSR 渲染接口和秒杀领券接口做压测，记录优化前后的 QPS、P99、LCP 硬数据。
* **Week 6：Docker 云端上线 + 实习经历联动升维 + 模拟面试拷打**
  * 部署上线生成可体验链接；把这套架构认知反向融入你的实习简历描述中；针对字节、拼多多真题进行多轮深挖模拟。
