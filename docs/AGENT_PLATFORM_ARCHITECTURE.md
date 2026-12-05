# 微内核插件化营销投放底座与 Agent 编排系统改造方案

> 本文档沉淀「平台微内核 + 插件化自描述物料/数据源 + 五层受控 Agent 编排」完整架构设计与演进路线，作为后续分步编码落地的唯一设计基线。

---

## 一、 核心架构定位与设计原则

1. **平台内核对具体业务玩法零耦合（Business-Agnostic Kernel）**：
   - 内核**不硬编码**任何特定业务概念（不写死 `productMap` / `couponMap`、不写死“主客态”开关、不写死特定抽奖/助力/积分表判断）。
   - 所有业务差异全部收敛进两类标准插件契约：**`MaterialManifest`（前端同构物料契约）** 与 **`ResourceProvider`（后端动态数据源与领域工具契约）**。
2. **双环 AI 分工边界（Build-time vs. Runtime 严格隔离）**：
   - **研发态（Build-time IDE）**：前端研发按 `MaterialManifest` 规范利用 Coding Agent 快速生成新组件源码与多态 Mock，经**自动化同构与契约合规单测（Compliance Test）**门禁验证后合入物料注册表；**严禁在线上运行时动态 `eval` 未经构建审计的裸组件代码**。
   - **投放态（Runtime Workbench）**：线上 Agent 动态内省注册表，解决运营最耗时的**「跨中台配池/多维筛品 + 绑真实业务 ID + 批量规则改版」**；确定性的单点微调与顺序调整仍交由高效率的沙箱 GUI 完成。

---

## 二、 平台微内核四大通用抽象契约

### 1. 物料自描述与多态预览契约（`MaterialManifest`）
单源定义（Single Source of Truth），一份声明同时驱动 **编辑器动态属性面板 + 画布多态预览器 + Agent JSON Schema 感知 + 运行时防线外键校验**：
- `type`：全局唯一组件类型标识
- `layer`：`'flow'`（常规文档流）| `'overlay'`（脱离文档流的浮层/弹窗层）
- `isContainer`：是否允许挂载子节点（替代散落的硬编码容器集合）
- `aiHint`：供 Agent 决策何时选用该组件的业务语义摘要
- `propsSchema`：带 `.describe()` 与外部资源引用元数据（`refProvider: string`）的 Zod Schema
- `fields`：驱动编辑器右侧通用 `<SchemaFormInspector />` 自动渲染控件的声明（彻底消灭手写 `if (node.type === ...)`）
- `previewVariants`：组件自声明的多态预览场景列表（如助力组件自声明 `host / guest`，签到组件自声明 `unclaimed / claimed`，无多态组件不声明则画布不展示多余开关）

### 2. 双轨图层通道与触发协议（`Flow` vs. `Overlay`）
- 通用浮层容器 `OverlayContainer`：仅定义通用触发时机 `trigger`（`onEnter` 开屏进场 / `onExitIntent` 返回离开挽留 / `manual` 手动唤醒）与频控策略，内部可自由嵌套任意业务组件（券卡、积分签到、规则文本等）。
- 沙箱预览交互规则：凡处于 `overlay` 通道的节点，未选中时默认收起不遮挡主文档流画布；当在大纲树选中该浮层或其后代节点时，画布自动展开预览该浮层。

### 3. 可插拔数据源与发版体检注册表（`ResourceProvider`）
统一将上下文动态数据抽象为 `resources: Record<ProviderName, Record<ResourceId, unknown>>`：
- `hydrate(ids, context)`：供 Node SSR 与画布沙箱按 `provider` 分组并行批量拉取实时状态（带独立超时熔断，单个慢数据源降级不阻塞整页 SSR 直出）。
- `audit(id, data, nodeContext)`：发版前体检（Pre-flight Check）钩子，由各业务域插件自检（如商品库存为 0 告警、券过期或门槛失配拦截、奖池余量为 0 拦截）。
- `agentTools`：向 Agent 暴露强类型参数化的查询与领域配置工具（如筛选商品、创建/调整奖池或积分任务池并返回真实业务 ID）。

### 4. 自动化物料合规门禁（`Material Compliance Suite`）
测试套件自动遍历 `MaterialRegistry` 中所有已注册物料及全部 `previewVariants`：
1. 校验每组 `previewVariant` Mock 数据必须通过该组件自身的 Zod Schema；
2. 在剥离 `window` / `document` 的纯 Node 环境下执行 `renderToString`，强制拦截任何破坏 SSR 同构安全的野生浏览器 API 调用。

---

## 三、 Agent 系统五层正交拆分与技术选型

| 拆分环节 | 核心解决痛点 | 选定技术方案 | 明确放弃的备选方案及原因 |
| :--- | :--- | :--- | :--- |
| **1. 契约自描述内省层** | 新增物料/数据源时零代码修改自动让 AI 学会用法与约束 | `MaterialRegistry` + Zod 运行时自动导出 JSON Schema | **放弃向量 RAG**：组件契约属小规模零容错强结构化协议，向量切片易漏字段引出幻觉；**放弃手写静态 Prompt**：必然与代码校验逻辑脱节；**放弃硬编码离线模板兜底**：彻底删除 `buildRuleFallbackPlan` 死板代码 |
| **2. 领域工具调用循环层** | 防海量商品撑爆上下文；支持跨系统建池/筛品拿到真实 ID | 原生 OpenAI 兼容 `tools` (Function Calling) + 手写受限步数 ReAct 状态机 (`MAX_STEPS = 4`) | **放弃全量商品塞 Prompt**：Token 爆炸且长文本算价/筛库存易错；**放弃 Text-to-SQL**：慢查询与注入风险；**放弃重型 LangChain**：原生 80 行状态机对流式帧与错误自愈掌控最细 |
| **3. 流式传输与增量协议层** | 消除整页生成 4~8s 白屏等待；局部改版低开销不误删 | HTTP `POST` + `ReadableStream` 传输行级 NDJSON 领域指令 (`page_init / add_node / update_props / move_node / remove_node`) | **放弃吐整棵嵌套 JSON**：无法逐节点完备校验上屏，局部改版浪费 Token；**放弃 RFC 6902 JSON Patch**：模型易漏改双向索引树父子指针；**放弃 WebSocket**：半双工流配 `AbortController` 足够且无长连接负担 |
| **4. 确定性运行时防线层** | 拦截幻觉资源 ID、非法叶子嵌套及局部微调越权改隔壁楼层 | 基于注册表 `isContainer` 与 `refProvider` 元数据的有状态流式图校验器 | **放弃小模型二次审查 (LLM-as-a-Judge)**：延迟翻倍且非 100% 确定；**放弃流结束整体校验**：避免最后一行小瑕疵导致整页合法节点全部作废 |
| **5. 客户端事务落地层** | 流式实时渲染 + 随时中断无残骸 + 整轮 AI 操作一键 `Cmd+Z` 撤回 | Zustand 命令模式逆向 Patch 事务栈 (`begin / commit / abortTransaction`) | **放弃深拷贝全量快照栈**：无法直接产出增量 `APPLY_PATCH` 驱动 `iframe` 局部刷新 |

---

## 四、 分阶段编码实施清单（按序逐步推进）

1. **Step A — 契约与微内核底座重构（`@flash/schema-protocol` + `@flash/ui-materials`）**：
   - 建立 `MaterialRegistry`（含字段描述、`refProvider` 元数据、`previewVariants`、`OverlayContainer` 浮层支持）；
   - 将 `PageRenderer` 的静态写死 `productMap/couponMap` 升级为通用 `resources` 字典 + `previewVariant` 透传；
   - 补齐自动化物料合规测试套件，并挂载第二个异构插件（如互动积分任务物料）验证零内核修改扩展。
2. **Step B — 后端 `ResourceProvider` 插件化与动态 SSR 升级（`@flash/core-server` + `@flash/render-engine`）**：
   - 抽象服务端 `ResourceProviderRegistry`，实现按页面引用自动分组并行 `hydrate` 与发版前 `audit` 体检接口。
3. **Step C — 纯粹动态化的五层 Agent 引擎落地（`@flash/core-server/ai`）**：
   - 删除原有硬编码 `buildRuleFallbackPlan` 兜底与固定顺序样板 Prompt；
   - 实现基于注册表动态生成 Schema 约束 + `tools` 多轮检索/动作循环 + 元数据驱动通用防线。
4. **Step D — 工作台通用动态面板与多态/浮层预览联调（`@flash/editor-studio`）**：
   - 用通用 `<SchemaFormInspector />` 替换右侧手写表单分支；接入组件多态预览胶囊、浮层选中自动展开与发版前体检报告面板。

---

## 五、 Agent 效果与提效双层评测体系（Offline Evals + Online Telemetry）

避免主观“肉眼试两条（Vibe Check）”或编造虚假人工耗时，在工程上建立可复现的双层评测闭环：

### 1. 离线自动化评测基准（`benchmarks/run-agent-evals.mjs` / `pnpm eval:agent`）
构建标准业务评测用例集（涵盖多维选品筛选、门槛匹配、新增异构组件编排、局部作用域改版、含幻觉诱导提示词），对任意配置的模型（如 `deepseek-flash` / `gpt-4o-mini`）自动跑分并输出报告：
- **协议一次合法率与自愈率（Schema Pass & Canonicalization Rate）**：统计模型原始输出直接合法比例、防线归一化修复比例及硬拦截比例，最终 `PageSchema` 拓扑合法率必须为 `100%`。
- **业务约束准确率（Deterministic Constraint Precision & Recall）**：不依赖模糊的 LLM 打分，直接用确定性断言回查最终 Schema 绑定的业务资源（例如断言选出的全部 `skuIds` 是否 100% 满足提示词要求的库存与价格区间、券门槛是否匹配）。
- **局部改版零误伤率（Scope Non-Regression Rate）**：在局部微调与批量替换用例中，断言非目标楼层节点 `100%` 未被篡改或误删。
- **性能与收敛成本（Latency & Trajectory）**：记录 Tool 调用轮数、首条指令上屏时间（TTFT）与端到端完成耗时，并与纯人工 GUI 所需离散交互步数（KLM 操作步数）做定量对照。

### 2. 在线人机协同采纳度埋点（B-side Copilot Telemetry）
在 `editor-store` 事务栈与 `publishRelease` 发版链路中记录真实采纳指标（行业标准 Copilot 核心考核口径）：
- **AI 事务撤销率（Undo Rejection Rate）**：`被用户通过 Undo 撤回的 AI 事务数 / AI 总提交事务数`，直接反映生成结果是否“帮倒忙”。
- **发版节点留存率（Publish Survival Rate）**：页面正式发布快照时，统计由 AI 生成并最终保留上线的节点占比（区分“零修改直通节点”与“人工微调后保留节点”），客观量化 AI 初稿对最终产出的真实贡献度。
