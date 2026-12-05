# Figma Dual-Agent Verification & Evaluation Platform

面向 **Figma-to-Code 双 Agent 的验证、确定性约束与自动化评测平台**（零 Docker 依赖，本地一键启动）。

## 核心双 Agent 架构

1. **Agent 1 — Figma 结构解析、边界分割与复用识别 Agent**（`POST /api/design/analyze`）
   - 解析 Figma JSON / Frame 链接并在本地画布高保真复现页面结构（图片自动去重转存至 `storage/assets/`）。
   - 将页面图层树分割为互不重叠的组件边界，明确识别：
     - **复用已有组件库**（对照 `@flash/ui-materials` 内置组件库及 `published/` 已发布组件）
     - **同页同构复用**（自动聚类多个结构相似的兄弟卡片）
     - **需新开发组件** / **静态布局**
   - **确定性约束护栏（Guardrails）**：自动拦截根节点与父子重叠节点、校验组件库白名单防止幻觉匹配、对提取的 Props 示例文案执行 grounded 防幻觉过滤，并输出结构化护栏报告。

2. **Agent 2 — 按组件边界契约编码的 Coding Agent**（`POST /api/design/generate` & `pnpm design:component`）
   - 接收 Agent 1 划分的组件边界、图层子树、强类型 Props 契约与交互约束。
   - **四重自动化验证与自愈闭环**：
     1. **AST 安全与结构门禁**：仅允许单一 `Component` 函数声明，禁止外部 `import/export`、`eval`、`fetch`、`dangerouslySetInnerHTML`。
     2. **`tsc --strict` 严格类型检查与自愈循环**：最多 3 轮自动将 TypeScript 诊断回传模型修复，完整记录每轮轨迹。
     3. **双态 SSR 合规门禁**：纯 Node 环境下同时验证 `live` 与 `canvas` 渲染，拦截野生浏览器 API 调用。
     4. **Prop 灵敏度 + HappyDOM 真实交互冒烟**：逐字段注入哨兵值验证 Props 真实绑定，并在 HappyDOM 中模拟点击/输入验证状态更新。
   - 生成的草稿自动写入 `packages/ui-materials/src/design/drafts/`，支持 Vite 秒级热更新挂载回画布验收，满意后一键冻结入库至 `published/` 供 Agent 1 后续复用。

3. **双 Agent 评测中心（`pnpm eval:platform` & 工作台「评测中心」Tab）**
   - 覆盖 3 阶段确定性黄金基准：
     - **Stage 1**：Figma 解析文本保留率、本地资源转存合规率、解析耗时
     - **Stage 2**：Agent 1 零重叠合法率、核心边界覆盖率、同构复用识别率、Props 零幻觉 grounded 率
     - **Stage 3**：Agent 2 Pass@1/Pass@3、双态 SSR 合规率、Prop 绑定灵敏度、HappyDOM 交互冒烟率、多实例回填与非法草稿门禁拦截率

## 精简后的 Monorepo 结构

| 包 / 应用 | 端口 | 职责 |
| :--- | :--- | :--- |
| `apps/editor-studio` | `5188` | 双 Agent 验证台、交互与 Props 验收、评测中心（`http://localhost:5188`） |
| `apps/core-server` | `4000` | Agent 1 & Agent 2 API、确定性门禁引擎、本地 JSON/静态资源存储 |
| `packages/schema-protocol` | - | Figma 协议解析、组件契约（Zod）、树拓扑不变量与双 Agent 报告 Schema |
| `packages/ui-materials` | - | 页面同构渲染器 `PageRenderer`、已有标准组件库、`drafts/` 与 `published/` 目录 |

## 快速启动（零 Docker）

```bash
# 1. 安装依赖（如刚更新过 package.json）
pnpm install

# 2. 并行启动后端 (4000) 与验证工作台 (5188)
pnpm dev

# 3. 运行全仓严格类型检查与单元测试
pnpm typecheck && pnpm test

# 4. 运行双 Agent 三阶段黄金评测基准（也可在工作台「③ 评测中心」一键触发）
pnpm eval:platform
```

> **模型配置**：在根目录 `.env` 中配置 `LLM_API_KEY`、`LLM_BASE_URL`、`LLM_MODEL`（OpenAI 兼容接口）。未配置 API Key 时，Agent 1 自动走离线启发式规则、Agent 2 支持「离线模板演练门禁」，可完整验证约束与评测闭环。
