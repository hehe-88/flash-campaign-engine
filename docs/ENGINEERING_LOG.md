# Engineering Decision & Performance Log（工程决策与复盘日志）

> 每攻克一个核心模块，在此记录 **「背景痛点 → 备选方案对比 → 最终决策与底层权衡 → 量化压测指标」**。这是面试深挖三层时的核心弹药库。

---

## ADR-001：页面状态树采用「双向索引扁平哈希表」而非嵌套树

* **背景痛点**：
  若采用直观的嵌套结构 `children: ComponentNode[]`，在搭建器高频编辑第 $k$ 层组件属性或跨层拖拽时，不可变状态更新需要沿祖先链逐层浅拷贝换新引用，导致整条组件链产生无效的 React Virtual DOM Diff 开销；且按 `nodeId` 查找节点需 $O(N)$ 递归遍历。
* **备选方案对比**：
  1. **深层嵌套树 (`children: ComponentNode[]`)**：直觉友好，但查找 $O(N)$、局部更新传染祖先引用。
  2. **单向扁平表（仅存 `parentId`）**：查找 $O(1)$，但无法表达同级兄弟节点的排列顺序；若引入 `order: number` 字段，插入/重排将导致后续所有兄弟节点批量修改。
  3. **双向索引扁平树（`nodes: Record<NodeId, ComponentNode>`，节点同时维护 `parentId` 与有序 `childrenIds: NodeId[]`）**：查找 $O(1)$，修改属性仅替换单节点引用（配合 Zustand selector 精准重渲染单组件），同级拖拽仅重排父节点的字符串 ID 数组。
* **代价与工程防线**：
  双向索引引入了引用冗余，持久化 JSON 或 AI 流式生成可能出现悬空指针、双向索引失配、环路（导致 SSR 递归栈溢出）或孤儿节点。因此在 `@flash/schema-protocol` 层通过 Zod `discriminatedUnion` + `validatePageTree`（DFS 图不变量校验）实现运行时强拦截。

---

## ADR-002：`@flash/schema-protocol` 边界防护三原则（Round 1 面试复盘沉淀）

1. **极端树深防爆栈（V8 Call Stack 保护）**：
   * **风险**：仅靠 `visited` 集合只能防环，无法防御深度为 20,000 层的合法单链树。V8 默认调用栈上限约 10,000 帧，深层递归 `back(nodeId)` 会直接抛出 `RangeError: Maximum call stack size exceeded` 打挂 Node SSR 进程。
   * **解法**：① 增加业务最大树深阈值（如 `MAX_TREE_DEPTH = 32`）；② 或将递归 DFS 改为基于显式数组栈 `stack = [{ id: rootId, depth: 0 }]` 的迭代遍历，栈空间转移至 V8 堆内存，彻底免疫调用栈溢出。
2. **电商金额 IEEE 754 精度红线（元 ↔ 分转换）**：
   * **风险**：在 JS 中 `19.99 * 100 === 1998.9999999999998`，若误用 `Math.floor(19.99 * 100)` 会得到 `1998`（每单少算 1 分钱造成线上资损）！
   * **解法**：全链路存储与传输一律使用整数“分”；前端输入框“元 → 分”必须使用 `Math.round(Number(yuan) * 100)` 或基于小数点字符串拆位补零转换；“分 → 元”展示使用 `(cents / 100).toFixed(2)`。
3. **跨窗口 `postMessage` 三重安全防线**：
   * **风险**：`event.data` 完全由发送方控制，第三方恶意页面若拿到窗口引用可伪造合法的 `FLASH_CANVAS_RPC_V1` 与 `action` 注入指令。
   * **解法**：接收端必须依次校验浏览器内核保证不可伪造的两个属性：① `event.origin === expectedOrigin`（同源/白名单校验）；② `event.source === iframeRef.contentWindow`（确认消息确系当前沙箱画布实例发出）；③ 最后才进入 `isCanvasRpcEnvelope(event.data)` 协议守卫。

---

## ADR-003：高并发场景下的 MySQL 8.0 表拆分、主键选型与复合索引设计

1. **可变草稿与不可变快照分离（`pages` + `page_releases`）**：
   * 若单表直接 `UPDATE schema_json`，会导致运营保存草稿污染线上流量、发版故障无法秒级回滚、无法同时承载正式与灰度双版本。
   * 拆分为 `pages`（草稿 + `active_release_id` / `gray_release_id` 流量指针）与 `page_releases`（只追加不修改的冻结快照），回滚退化为 `O(1)` 指针切换。
2. **聚簇索引防页分裂（`BigInt` 自增 vs 随机字符串主键）**：
   * InnoDB 主键即聚簇索引（物理行按主键顺序存储在 16KB 数据页中）。低频配置表（`pages`、`coupons`）可用 `cuid`；高频追加写流水表（`coupon_claims`、`telemetry_events`）强制采用 `BIGINT AUTO_INCREMENT`，确保每次写入位于 B+ 树尾部顺序追加，消除随机插入导致的页分裂（Page Split）。
3. **唯一索引的业务粒度（单列 `@unique` vs 联合 `@@unique`）**：
   * `idempotency_key` 全局唯一，建单列 `@unique` 拦截弱网重试；
   * “一人一券”或“同一任务同一好友限助力一次”属于组合唯一约束，必须建联合唯一索引 `@@unique([couponId, userId])`，避免误建单列 `userId` 唯一索引导致用户全站只能领一张券。
4. **最左前缀原则与真实 `EXPLAIN` 验证（`telemetry_events`）**：
   * 针对看板核心查询 `WHERE page_id = ? AND release_id = ? AND event_type = ? AND created_at >= ?`，按「等值过滤列在前、范围查询列置后」建立 `(page_id, release_id, event_type, created_at)` 复合索引。
   * 实测 MySQL 8.0 `EXPLAIN`：完整匹配最左前缀时命中复合索引（`key_len = 429`）；若跳过首列直接查询 `WHERE event_type = 'expose'`，索引失效退化为 `type = ALL` 全表扫描。

---

## ADR-004：BullMQ 异步落库中的「InnoDB 外键 S 锁升级 X 锁死锁」排查与根治实录（面试王炸案例！）

* **故障现象**：
  在压测 `500 并发抢 100 张券` 时，Redis Lua 原子层在 80ms 内精准放行了 100 个请求并投递至 BullMQ（Worker 并发度 `concurrency = 20`）。然而 1.2 秒后检查 MySQL `coupons.remaining_stock`，发现仍有 25 张处于重试延迟队列中尚未落盘。
* **底层根因排查（MySQL InnoDB 锁机制）**：
  初版 Worker 事务内的执行顺序为：
  1. 先执行 `INSERT INTO coupon_claims (coupon_id, ...)`：由于 `coupon_claims.coupon_id` 存在指向父表 `coupons(id)` 的外键约束，InnoDB 为防止父行在子行插入期间被删，会自动对父表 `coupons` 对应行加 **行级共享锁（S-Lock）**；
  2. 紧接着执行 `UPDATE coupons SET remaining_stock = remaining_stock - 1 WHERE id = ?`：尝试将当前事务持有的父行锁升级为 **排他锁（X-Lock）**；
  3. 在 20 个并发 Worker 事务同时推进时，事务 A 与事务 B 同时持有同一张券的 `S-Lock`，又同时等待对方释放 `S-Lock` 以升级 `X-Lock`，瞬间构成环路等待，触发 InnoDB `Error 1213: Deadlock found when trying to get lock`，被迫回滚进入 BullMQ 指数退避重试！
* **根治方案与优化后效果**：
  调整事务内的加锁拓扑顺序：**先执行 `UPDATE coupons ...` 直接串行竞争父表行的排他锁 `X-Lock`（无锁升级环路），再执行 `INSERT INTO coupon_claims`**（若唯一索引冲突则整事务原子回滚归还库存）。
  修复后复测 `pnpm bench`：100 条异步流水 **0 死锁、0 重试**，瞬间完成落库达成 `remaining_stock = 0`，端到端领券吞吐量稳定达到 **`6,212 QPS`**（相比直接 DB 行锁 `849 QPS` 提升 **7.3 倍**，P95 延迟从 `253.65ms` 降至 `24.65ms`）。


---

## ADR-005：人机协同受控 Schema 编排、事务级 Undo 与动静分离 SSR 升级

1. **为什么摒弃“AI 直出裸代码”与“全量 JSON 覆盖”，改用「NDJSON 增量 Patch + 三重运行时防线」**：
   * 电商大促页面严禁不可审计的裸代码上线（存在金额精度偏差、漏传幂等键、漏埋曝光点位等资损风险）；而让大模型每次重吐整棵页面 JSON 延迟高且极易误伤无关楼层。
   * 落地「AI 与人工共用同一套扁平树 Patch 管道」：服务端注入真实商品池（`products`）与独立券池（`coupons`）目录，约束模型按行输出 NDJSON 动作指令，并依次经过 **Zod 语法校验 → 目录真实 ID 引用核验（剔除幻觉 SKU / 拦截非法券 ID）→ 局部子树作用域锁（Scope Guard，选中楼层微调时物理隔离其它楼层）**。
2. **事务级原子撤销栈（Transaction Undo）**：
   * 将 AI 一轮对话流式输出的多条 Patch 指令聚合为单个 `HistoryEntry (patches: SchemaPatch[])`；流式到达期间画布实时渐进渲染，流结束提交为 1 条历史记录（中途异常则 `abortTransaction` 自动逆序回滚半成品），使运营按一次 `Cmd+Z` 即可原子撤回整轮 AI 修改。
3. **动静分离数据绑定与 SSR 资源生命周期修复**：
   * 解除页面 Schema 对商品价格及优惠券面额的静态硬编码，仅保存 `skuIds` 与 `couponId` 引用；SSR 阶段静态布局走 L1/L2 Singleflight 缓存，动态价格与实时售罄状态走 350ms 独立超时预算的 BFF 批量聚合（下游抖动仅降级局部动态卡片，不阻塞主会场渲染）。
   * 修复 SSR `Promise.race` 超时熔断未在 `finally` 中调用 `clearTimeout` 导致高并发下悬空 Timer 堆积问题，以及补齐 `move_node` 祖先链防环校验与沙箱 `ResizeObserver` 尺寸同步。
