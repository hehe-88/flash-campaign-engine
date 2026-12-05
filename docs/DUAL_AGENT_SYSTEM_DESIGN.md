# Figma-to-LowCode 双 Agent 协同研发系统架构设计文档

> 本文档系统记录本项目的业务痛点抽象、整体架构范式、核心协议定义、双 Agent 分工与门禁机制、技术选型取舍（Why / What / Why Not）以及离线评测体系，作为后续编码迭代与架构复盘的统一基线。

## 1. 问题定义与真实边界

### 1.1 核心业务痛点：上下游规范不对称与 Dev-to-Ops Gap
在高频迭代的营销活动页（大促主会场、分会场、专题页）研发中，存在两处核心断层：
1. **上游（设计稿）弱规范 vs 下游（代码与低代码平台）强协议**：
   - 活动页追求视觉新鲜感，设计师常解绑（Detach）老组件改样式或手绘新区块，图层树充斥 `Frame 427319`、`Group 12` 等无语义命名。
   - 传统研发在评审会上需人工翻阅历史组件库、肉眼对比本次设计稿与老组件的差异，再手动决定“直接复用 / 在老组件上增量改字段 / 新写组件”，极易破坏兼容性或漏同步低代码配置 Schema。
2. **研发交付组件 vs 运营搭建页面之间的 Gap（Dev-to-Ops Gap）**：
   - 开发交付的是抽象的物料包和英文 Props，运营面对的是空白低代码画布和具体的设计稿。
   - 运营常常不知道“这页该拖哪些组件、怎么嵌套”，也看不懂右侧属性面板里的字段含义，导致反复找开发答疑甚至返工改组件。

### 1.2 为什么必须用 Agent？确定性代码与 Agent 的职责边界
若设计师 100% 严格使用带唯一 `componentKey` 的标准 Figma 组件库，确定性脚本查表映射即可完成，无需 Agent。本系统严格遵循**“规则能算准的绝不交给 LLM，只把 Agent 用在语义断层与自愈闭环上”**的原则：

| 环节 | 实现方式 | 设计依据 |
| :--- | :--- | :--- |
| Figma 坐标/字号/色值/几何布局推断、图片去重转存、已绑定 `componentKey` 精确匹配 | **纯确定性代码** | 规则 100% 确定，零幻觉、低延迟、零 Token 成本。 |
| AST 安全扫描、`tsc --strict` 编译、双态 SSR、Prop 灵敏度、HappyDOM 交互冒烟、画布节点回填 | **纯确定性代码** | 质量底线不可靠概率判断，必须是确定性门禁。 |
| **1. 非规范图层的语义边界分割 & 组件库模糊 Diff** | **Agent 1** | 面对无语义命名图层，规则代码无法判断组件边界，也无法识别“与老组件 80% 相似但缺一个角标”的增量改造需求。 |
| **2. 提炼面向运营的业务 Props 契约（含 `helpText`）** | **Agent 1 & 2** | 纯代码只能机械提取 `text1 / text2`，只有大模型能结合上下文提炼出 `title / badgeText` 及运营可读的配置说明。 |
| **3. 按协议生成/增量改造带交互的组件代码 + 报错自愈** | **Agent 2** | 传统规则 D2C 只能生成静态布局，无法写出带 `useState` 交互、严格绑定 Props 或基于老组件增量扩展的代码；单次生成易出错，需要“生成 → 门禁诊断 → 反思修复”的 Agent 自愈闭环。 |

### 1.3 客观的能力边界（非目标）
- **不替代复杂领域后端逻辑**：涉及支付、风控、复杂抽奖并发状态机的核心逻辑仍由研发或宿主层适配器承接，Agent 聚焦符合低代码协议的 UI 与前端基础交互。
- **目标不是 0% 人工微调，而是把返工收敛到可控区间**：通过协议约束与门禁，把研发从重复样板与协议对齐中解放出来，用 `editDiffRatio` 量化人工微调占比。
- **运营仍负责真实业务数据绑定**：系统自动完成 80% 的页面结构搭建与原稿静态内容预填，真实大促商品池 ID、券 ID 与投放规则仍由运营填入。

## 2. 传统流程 vs 双 Agent 提效流程对照

### 2.1 传统活动页开发与上线流程

```mermaid
flowchart TD
    D1["1. 设计出稿: Figma 视觉稿 (含多状态 / 弱规范图层)"]
    P1["2. 需求评审: 人工翻老组件代码、肉眼比对差异, 口头对齐玩法与改造点"]
    C1["3. 前端开发: 增量修改老组件或新写 TSX + 手写配置 Schema + 写使用说明"]
    T1["4. 人工联调测试: 手动排查 SSR 报错 / 属性漏绑 / 兼容破坏"]
    R1["5. 打包交付: 上传组件至低代码平台物料池"]
    O1["6. 运营搭建: 面对空白画布从零拖拽 + 猜属性含义 + 逐项填文案"]
    L1["7. 验收上线: 发现状态缺失或配错 -> 延期返工"]

    D1 --> P1 --> C1 --> T1 --> R1 --> O1 --> L1

    T1 -.->|"漏绑 Prop / 破坏兼容返工"| C1
    O1 -.->|"不知道怎么搭 / 属性无效果 -> 反复找开发答疑改代码"| C1
    L1 -.->|"视觉或状态不符 -> 退回重配"| O1
```

### 2.2 双 Agent 提效后的理想开发与上线流程

```mermaid
flowchart TD
    D2["1. 设计出稿: 导入 Figma JSON / Frame 链接 (+ 可选 PRD 补充说明)"]
    S2["确定性解析层 (纯代码): 几何布局推断 + 图片转存 + 生成初始 PageSchema 骨架"]
    A1["Agent 1 (规划与 Diff): 语义切分组件 + 对比组件库字段 -> 产出四态评估单与结构化修改清单"]
    H2["2. 评审与开发确认门禁 (Human-in-the-Loop): 审核 Diff、覆写状态、补充交互约束 -> 锁定 DevWorkPlan"]

    M2["直接复用区块 (reuse_direct): 自动实例化老组件并预填原稿文案与样式"]
    A2["3. Agent 2 (受约束编码): 按统一协议规范生成新组件或增量改造老组件 + 同源产出中文 Manifest"]
    G2["4. 自动化四重门禁与自愈 (测试): AST 安全 + tsc --strict + 双态 SSR + Prop 灵敏度 + HappyDOM 交互冒烟"]
    C2["开发验收与冻结发布: 热更新预览 + 少量微调 -> 写入 published/ 组件库"]

    F2["5. 自动回填交付 (纯代码): 画布中 DesignGap 一键替换为正式组件并绑定原稿数据"]
    O2["6. 运营微调搭建: 基于已搭好 80% 的预填草稿 + 中文属性说明 (helpText) + 多态预览, 仅绑业务 ID"]
    L2["7. 评测与发版上线: 拦截未发布草稿/缺口 -> 正式上线"]

    D2 --> S2 --> A1 --> H2
    H2 -->|"直接复用"| M2 --> F2
    H2 -->|"增量改造或新开发"| A2 --> G2
    G2 -.->|"门禁报错自动回传修复 (最多 3 轮)"| A2
    G2 -->|"全部通过"| C2 --> F2
    F2 --> O2 --> L2
    L2 -.->|"新组件沉淀入库, 提升下次复用率"| A1
```

## 3. 整体架构范式与核心选型取舍

### 3.1 四段式流水线（确定性代码 + 双 Agent + Human-in-the-Loop）
为避免大模型在长链路中的**误差累积**（5 步串联若每步 80% 准确率，端到端可用率仅约 32%），系统拆分为四段正交流水线，各段之间通过 `packages/schema-protocol` 强类型 JSON 契约通信：
1. **确定性前置解析层**（`packages/schema-protocol/src/figma.ts`）
2. **Agent 1：全局规划与 Diff 评估**（`apps/core-server/src/design/design.controller.ts`）
3. **Human-in-the-Loop 确认门禁：开发工作单 `DevWorkPlan`**（`apps/editor-studio`）
4. **Agent 2：单组件隔离编码与四重门禁自愈**（`apps/core-server/src/design/coding-agent.service.ts`）

### 3.2 关键架构取舍（Why Not Other Options）

| 决策点 | 选定方案 | 放弃的备选方案及原因 |
| :--- | :--- | :--- |
| **输入形态** | Figma 结构化 JSON + 确定性布局解析 | **放弃截图 + 多模态 VLM 端到端生码**：丢像素/色值/层级结构；无法感知私有组件库做复用/改造；产出的是一次性静态页面，无法接入低代码属性面板。 |
| **Agent 拓扑** | 双 Agent 解耦（规划 Agent 1 + 编码 Agent 2）+ 人工确认门禁 | **放弃单全能 Agent**：整页图层树 + 全量组件库 + 多组件源码塞进同一上下文导致注意力退化且无法局部重试。<br>**放弃多角色自由对话 Multi-Agent**：延迟翻倍、Token 暴涨、传话失真；仅当上下文需要物理隔离且契约边界明确时才拆分 Agent。 |
| **Agent 1 组件库输入** | 只传组件库**字段级契约（`propsFields` / `fields`）** | **放弃把所有老组件 TSX 源码全塞进 Prompt**：上下文爆炸且引入大量样式噪声；判断是否复用/缺字段看接口契约即可，源码留到 Agent 2 动手改单个组件时按需读取。 |
| **修改清单形态** | 结构化原子变更项数组（`ComponentModificationItem[]`） | **放弃纯自然语言段落**：无法让开发逐条勾选确认，Agent 2 易漏改或破坏老字段兼容，且离线评测无法做确定性 grounded 校验。 |
| **代码质量验证** | 确定性四重门禁（AST + `tsc --strict` + 双态 SSR + Prop 灵敏度 + HappyDOM） | **放弃 LLM-as-a-Judge 二次审查**：延迟翻倍且仍是非确定性概率判断，无法保证 100% 编译通过与 SSR 安全。 |

## 4. 契约驱动层设计（Schema-Driven Architecture）

`packages/schema-protocol/src/design.ts` 是整个系统的“合同”与“质检标准”，承担四项职责：① 用 Zod 锁死大模型输出格式；② 让前后端、双 Agent、低代码渲染器共享同一份强类型定义；③ 将画布实例视角翻译为去重后的研发任务视角；④ 为离线评测提供确定性打分尺子。

### 4.1 组件识别四态分类（`recognizedComponentStatusSchema`）
- `reuse_direct`：老组件能力完全覆盖设计稿（0 开发量），附带 `propBindings` 预填映射（兼容历史落盘值 `matched` 自动归一化）。
- `modify_existing`：命中老组件（`matchedMaterialType`），但存在缺口，必须附带结构化 `modifications`。
- `new_component`：组件库无合适底座，需全新开发；同页同构兄弟卡片通过相同的 `reusableGroup` 与 `componentName` 标记。
- `static_layout`：无交互静态结构（系统状态栏、纯分割标题等）。

### 4.2 结构化修改清单（`componentModificationItemSchema`）
```ts
{
  id: string;
  kind: 'add_prop' | 'update_style' | 'add_variant' | 'add_interaction';
  targetProp?: string;      // 涉及的已有或新增字段 key
  label?: string;           // 给运营看的中文名
  propType?: 'text' | 'image' | 'color' | 'number' | 'boolean' | 'list';
  sample?: string;          // 来自原稿的示例值（供防幻觉护栏校验）
  description: string;      // 一句话改法说明
  breaking: boolean;        // 是否破坏老组件兼容性（默认 false）
}
```

### 4.3 开发确认工作单（`devWorkPlanSchema`）
通过纯函数 `buildDevWorkPlanFromAnalysis(analysis, pageSlug)` 将按画布节点输出的 `DesignAnalysis` 聚合去重为面向研发的 `DevWorkPlan`：
- `directReuseItems`：汇总所有 `reuse_direct` 节点及其 `propBindings`，一键应用至画布。
- `devTasks`：按 `action + componentName / reusableGroup` 去重合并，每个任务记录 `targetCanvasNodeIds: string[]`（发布后一键批量回填全部同构实例）、`approvedModifications`、`approvedProps` 和 `devNotes`。

### 4.4 消除 Dev-to-Ops Gap 的同源元数据
在 `recognizedPropSchema` 与 `designContractSchema.fields` 中内置 `helpText`（面向运营的一句话配置说明）和 `required`，由 Agent 1/2 同源产出，直接驱动右侧 `SchemaFormInspector` 表单提示。

## 5. Agent 1 设计：结构拆解、Diff 评估与护栏

实现位置：`apps/core-server/src/design/design.controller.ts`（`POST /api/design/analyze`）。

### 5.1 输入组装
- 兼容直接传入 `DesignFrame` 或 `{ frame: DesignFrame, prdContext?: string }`。
- 向模型注入：压缩后的图层大纲 `designTree` + 内置物料库 `propsFields` + 已发布组件 `publishedDesignContracts.fields` + 可选 `prdContext`。

### 5.2 应对“Props 没变但接口/交互变了”的三层防线
Figma JSON 仅包含视觉信息，不包含隐藏接口与状态机，系统通过三层机制解决：
1. **架构解耦（低代码 UI 与数据源分离）**：组件内禁止硬编码 `fetch()`，后端数据由宿主层 `PageRenderer` 的 `ResourceProvider` 按需批量拉取并通过 Context（`useResourceItem`）注入；纯换接口地址无需改 UI 组件源码。
2. **输入补全（`prdContext`）**：支持在分析时传入简短活动玩法说明，使 Agent 1 能识别隐性交互变化并输出 `add_interaction` 修改项。
3. **人工覆写（Human-in-the-Loop）**：开发在工作单里可随时将 `reuse_direct` 覆写为 `modify_existing` 并追加自定义修改项或交互说明。

### 5.3 确定性防幻觉护栏（Guardrails）
所有 LLM 输出必须经过以下确定性代码校验并输出 `Agent1GuardrailReport`：
1. **拓扑合法性**：剔除根节点、不存在的节点 ID 与父子重叠节点（优先保留更细粒度的子组件）。
2. **组件库白名单**：`reuse_direct / modify_existing` 的 `matchedMaterialType` 若不在真实组件库中，强制降级为 `new_component` 并清空 `modifications`。
3. **Props Grounded 过滤**：非空示例文案必须能在对应 Figma 子树文本中找到依据，拦截模型凭空编造的字段。
4. **修改清单三道护栏**：
   - 剔除 `add_prop` 中目标老组件已经存在的冗余字段；
   - 剔除 `add_prop` 中原稿子树里不存在依据的幻觉 `sample`（计入 `droppedHallucinatedModsCount`）；
   - `modify_existing` 经过滤后若 `modifications` 为空，自动收敛为 `reuse_direct`。

## 6. Agent 2 设计：统一协议约束、增量改造与门禁自愈

实现位置：`apps/core-server/src/design/coding-agent.service.ts`（`POST /api/design/generate` & `publish`）。

### 6.1 两种研发执行模式
- **`create_new`（新建组件）**：接收组件边界图层、`DesignContract`（含 `helpText`）与交互说明，生成 `design.<Key>@dev` 草稿。
- **`modify_existing`（增量改造老组件，规划于 Step 4 落地）**：按需读取 `baseMaterialType` 对应的单个老组件源码与开发确认的 `approvedModifications`，约束模型在保持现有 Props 向后兼容（`breaking: false`）的前提下生成升级版草稿（如 `v1 → v2`）。

### 6.2 显式化统一页面协议约束
将低代码平台对组件代码的所有硬性规范抽离为显式规范（Spec）注入 Agent 2：
- 单一 `function Component(props: Props): React.ReactElement` 声明，由包装器统一注入 `React`、`manifest` 与强类型 `Props`；
- 仅使用 `React.useState` 等同构安全 Hook 处理组件本地 UI 交互，严禁外部 `import / export`、`eval`、`Function`、`fetch`、`dangerouslySetInnerHTML` 以及 SSR 首帧访问 `window / document`；
- 必须消费 `contract.fields` 中的全部字段，确保运营在属性面板修改任意字段都能驱动 DOM 更新。

### 6.3 四重确定性门禁与自愈闭环
1. **AST 安全与结构校验**：使用 TypeScript Compiler API 静态检查唯一函数声明与禁用调用/属性。
2. **`tsc --strict` 严格类型检查**：失败时将编译器诊断信息回传模型，最多自动修复 3 轮，完整记录每轮 `CodingAttemptTrace`。
3. **双态 SSR 合规验证**：纯 Node 环境下通过 `PageRenderer` 同时渲染 `live` 与 `canvas` 模式，拦截野生浏览器 API。
4. **Prop 灵敏度 + HappyDOM 真实交互冒烟**：逐字段注入哨兵值验证 DOM 响应率（100% 绑定），并在 HappyDOM 中模拟真实点击/输入验证状态变更。

## 7. 低代码物料架构与扩展性说明

- **UI 与数据源分离（`ResourceProvider`）**：常规业务组件常把 `fetch` 写在组件内，但在低代码平台中，由 `PageRenderer` 宿主层统一收集整页引用 ID、合并批量请求并注入 React Context（`packages/ui-materials/src/context.tsx`），可同时解决“请求爆炸”“画布离线多态预览”和“Agent 安全生成”三个问题。
- **跨组件通信扩展**：父子容器通信由容器组件管理（如 `TabsContainer`）；兄弟跨组件联动可通过 `PageRenderer` Context 暴露受控事件总线 / 共享页面状态实现解耦（当前版本聚焦主干双 Agent 闭环，不做过度编排）。

## 8. 离线黄金基准与评测体系

实现位置：`apps/core-server/scripts/run-platform-evals.ts` 与工作台「评测」视图（`DesignEvaluation.tsx`）。

为避免主观“肉眼试两条（Vibe Check）”，建立覆盖全链路的确定性 3 阶段黄金基准评测，并支持不同模型与“有无护栏”消融对比：
- **Stage 1（Figma 解析保真）**：原稿文本保留率（目标 100%）、本地图片去重转存可读率、解析耗时。
- **Stage 2（Agent 1 拆解与 Diff 质量）**：组件边界零重叠合法率（100%）、核心边界覆盖率、同构复用识别率、Props 零幻觉 grounded 率、*（规划扩展）已有组件复用/改造判定准确率与修改清单 grounded 率*。
- **Stage 3（Agent 2 编码、门禁与回填）**：Pass@1 / Pass@3 编译通过率、双态 SSR 合规率（100%）、Prop 绑定灵敏度（100%）、HappyDOM 真实交互冒烟率、多实例回填保真与非法草稿拦截率、以及发布阶段统计的开发人工返工占比（`editDiffRatio`）。

## 9. 当前实施进度与后续路线图

- [x] **Step 1 — 整体架构范式与业务边界确立**（确定性解析 + 双 Agent + Human-in-the-Loop）
- [x] **Step 2 — 契约驱动协议升级**（`packages/schema-protocol/src/design.ts`：四态分类、结构化修改清单、`DevWorkPlan` 聚合函数、运营 `helpText`）
- [x] **Step 3 — Agent 1 升级与防幻觉护栏**（`apps/core-server/src/design/design.controller.ts`：喂入组件库 `propsFields`、支持 `prdContext`、修改清单三道确定性护栏）
- [ ] **Step 4 — Agent 2 升级与开发工作单联调**：
  - 抽取显式统一组件协议规范注入 Agent 2，并在生成的 `manifest` 中保留 `helpText`；
  - 支持 `action: 'modify_existing'` 按需读取老组件源码并按修改清单增量升级；
  - 在 `apps/editor-studio` 中落地「开发工作单」视图（审阅四态结果、勾选修改项、覆写状态、补充 `devNotes`、派发 Agent 2 并一键回填画布）及 `SchemaFormInspector` 渲染 `helpText`。
- [ ] **Step 5 — 端到端离线评测扩展与对比实验**：在 `run-platform-evals.ts` 补齐修改清单与 `modify_existing` 评测用例，跑通黄金设计稿与消融对比报告。
