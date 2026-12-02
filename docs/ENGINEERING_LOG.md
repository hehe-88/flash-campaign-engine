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
