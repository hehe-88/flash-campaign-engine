# Figma-to-Code 双 Agent 系统线上化改造与生产架构方案

> 本文档面向当前 `flash-campaign-engine` 本地单机原型，给出完整的**线上生产环境改造方案、核心技术选型及取舍依据（What / Why / Why Not）**，以及分阶段落地路径。

---

## 1. 现状诊断：为什么当前版本无法直接上线？

当前项目已跑通“Figma 导入 → Agent 1 解析与四态判定 → Agent 2 协议编码与四重门禁 → 本地热更新预览 → 发布入库”的完整逻辑闭环，但其底层高度耦合于**本机文件系统与单进程运行态**：

| 环节 | 当前本地实现 | 关键代码位置 | 无法直接上线的核心原因 |
| :--- | :--- | :--- | :--- |
| **组件库扫描与复用识别** | 扫描本地 `packages/ui-materials/src/design/` 目录，静态导入 `published/index.ts` | [coding-agent.service.ts](file:///Users/fzx/Desktop/code/flash-campaign-engine/apps/core-server/src/design/coding-agent.service.ts#L43-L47), [renderers.tsx](file:///Users/fzx/Desktop/code/flash-campaign-engine/packages/ui-materials/src/design/renderers.tsx#L15) | 线上容器无状态、多副本部署，重启即丢盘，不同实例无法共享本地文件。 |
| **Coding Agent 校验与运行** | 在 NestJS 主进程内同步执行 `execFileSync(tsc)` 并 `await import()` 模型生成的文件 | [coding-agent.service.ts](file:///Users/fzx/Desktop/code/flash-campaign-engine/apps/core-server/src/design/coding-agent.service.ts#L840-L872) | **高危安全风险（RCE）**：即便有 AST 白名单，仍有死循环、OOM、沙箱逃逸风险；且编译与 LLM 多轮重试会阻塞 API 主服务。 |
| **草稿预览与画布加载** | 通过 Vite `import.meta.glob('./drafts/*.tsx')` 依赖本地开发态 HMR | [dev-drafts.ts](file:///Users/fzx/Desktop/code/flash-campaign-engine/packages/ui-materials/src/design/dev-drafts.ts#L9-L11) | 线上前端是构建好的静态产物，不可能每生成一个草稿组件就重新 build 并发布一次前端应用。 |
| **页面、图片与评测存储** | 写入本地 `storage/data/pages.json`、`storage/assets/` 与 `design-work/*.run.json` | [local-store.service.ts](file:///Users/fzx/Desktop/code/flash-campaign-engine/apps/core-server/src/storage/local-store.service.ts#L39-L41), [asset-storage.service.ts](file:///Users/fzx/Desktop/code/flash-campaign-engine/apps/core-server/src/assets/asset-storage.service.ts#L41) | 无法支撑并发读写、无法持久化，且本机 HTTP 图片地址无法直接对外网 C 端提供 CDN 加速。 |
| **并发控制与访问安全** | 使用本地 `.publish-lock` 目录做发布锁；接口使用 `LocalDesignAccess` 限制仅本机回环访问 | [coding-agent.service.ts](file:///Users/fzx/Desktop/code/flash-campaign-engine/apps/core-server/src/design/coding-agent.service.ts#L947-L948), [design.controller.ts](file:///Users/fzx/Desktop/code/flash-campaign-engine/apps/core-server/src/design/design.controller.ts#L64-L81) | 无用户鉴权与角色隔离，多人并发发布或同屏编辑会产生数据覆盖。 |

> **关键利好**：当前项目在 [coding-agent.service.ts](file:///Users/fzx/Desktop/code/flash-campaign-engine/apps/core-server/src/design/coding-agent.service.ts#L55-L64) 中已经制定了极佳的组件协议约束——**单函数组件、禁止外部 `import/export`、外部注入 `React`、纯内联样式、不可变版本 `Key@vN`**。这让线上“毫秒级动态编译 + 远程组件加载”的改造成本大幅降低。

---

## 2. 线上目标架构总览

改造的核心思想是**将“读写本地代码仓库”彻底解耦为 5 个无状态/云原生闭环**：

```mermaid
flowchart TB
    subgraph Client["前端与隔离预览层"]
        Studio["运营/研发搭建台 (editor-studio)\nSSO 登录 / 任务监控 / 属性配置"]
        PreviewIframe["独立子域名预览沙箱 (preview-sandbox.*)\nsandbox iframe + CSP 隔离渲染草稿"]
        CPage["C 端线上活动页\nSSR / CDN 静态快照 + 按需加载远程组件"]
    end

    subgraph ControlPlane["控制面 (core-server 无状态多副本)"]
        Gateway["API Gateway + SSO/RBAC 鉴权"]
        Agent1["Agent 1 编排服务\nFigma 确定性解析 + 组件库检索 Diff"]
        JobAPI["异步任务调度 & SSE 进度推送"]
    end

    subgraph DataPlane["数据与资产层"]
        PG[("PostgreSQL + pgvector\n组件 Manifest / 源码快照 / 页面 Schema / 评测记录")]
        Redis[("Redis\nBullMQ 任务队列 / 缓存 / 分布式锁")]
        OSS[("对象存储 OSS/S3 + CDN\nFigma 转存切图 / 编译后组件 ESM Bundle")]
    end

    subgraph ExecutionPlane["隔离执行面 (Sandbox Worker 集群)"]
        Worker["Coding Agent Worker\nLLM 生成 & 最多 3 轮自愈"]
        Sandbox["无网隔离沙箱 (Docker / gVisor / MicroVM)\n1. AST + tsc --strict\n2. 双态 SSR + happy-dom 校验\n3. esbuild 编译为远程 ESM"]
    end

    subgraph GitOps["可选沉淀通道 (核心组件库)"]
        GitPR["GitHub / GitLab API\n自动建分支提 PR -> CI 发版"]
    end

    Studio --> Gateway
    Gateway --> Agent1
    Gateway --> JobAPI
    Agent1 <-->|"查元数据 / Top-K 向量召回"| PG
    Agent1 -->|"Figma 切图转存"| OSS
    JobAPI -->|"投递编码/发布任务"| Redis
    Redis --> Worker
    Worker <-->|"源码校验/编译"| Sandbox
    Sandbox -->|"上传 draft/vN .mjs"| OSS
    Worker -->|"写回版本元数据 & 进度"| PG
    Worker -->|"推送实时状态"| Redis
    Redis -.->|"SSE 推流"| Studio

    Studio -.->|"postMessage 同步 Schema"| PreviewIframe
    PreviewIframe -->|"按 bundle_url 动态 import()"| OSS
    CPage -->|"按 PageRelease 快照加载"| OSS
    Gateway -.->|"高价值组件一键沉淀"| GitPR
```

---

## 3. 分模块改造方案与技术选型（What / Why / Why Not）

### 模块一：组件元数据中心与持久化存储（Material Registry）

#### 改造方案
- 废除线上扫描本地目录与读写 `pages.json` 的方式，建立统一的 **Material Registry** 与业务数据库。
- **数据分层存储**：
  1. `materials` / `material_versions`：存储 `component_key`、`version`（唯一约束 `(component_key, version)`）、`status`（`draft` / `published` / `deprecated`）、`manifest_json`（`DesignContract`）、`source_code`（TSX 源码）、`bundle_url`（CDN 地址）、`embedding`（语义向量）。
  2. `pages` / `page_releases`：存储页面草稿 Schema，以及发布时锁定的不可变快照（固化每个组件的具体版本号与 `bundle_url`，防止组件升级影响历史线上活动页）。
  3. `coding_jobs` / `eval_runs`：存储 Agent 执行状态、每轮重试诊断轨迹、人工修改率 `editDiffRatio` 与门禁指标。
- **Agent 1 检索策略演进**：
  - 组件数 < 50：从 DB/Redis 缓存直接读取全量精简 Manifest（不含源码，控制 Token 成本）；
  - 组件数 ≥ 50：使用 `pgvector` 做语义向量召回（Top-K 候选组件）+ 规则精确匹配；仅在判定为 `modify_existing` 时，按需把对应老版本的 `source_code` 注入给 Agent 2。

#### 技术选型与理由

| 选型 | 为什么选它（Why） | 为什么不选替代方案（Why Not） |
| :--- | :--- | :--- |
| **PostgreSQL + `pgvector`** | 1. 强事务 + 联合唯一索引天然替代 `.publish-lock`，彻底解决并发版本冲突；<br>2. `JSONB` 完美承载 `PageSchema` 和 `DesignContract`；<br>3. `pgvector` 插件即可满足数千级组件的向量召回，无需维护两套数据库。 | - **不选线上实时 `git clone` 扫仓库**：IO 极慢、无结构化查询能力、无法存储草稿态和运行指标。<br>- **不选独立向量数据库（Milvus/Pinecone）起步**：企业组件库规模通常在几百到几千个，引入独立向量库会带来双写一致性与运维负担。<br>- **不选纯 MongoDB**：版本发布锁、关系查询（页面引用了哪些组件版本）在关系型数据库中更稳健。 |
| **Prisma 或 Drizzle ORM** | TypeScript 类型安全，与现有 Monorepo + Zod 体系无缝衔接，迁移脚本规范可控。 | - **不选裸写 SQL 拼接**：表结构演进和字段类型校验容易出错。 |

---

### 模块二：异步任务队列与隔离执行沙箱（Sandbox Worker）

#### 改造方案
- **控制面与执行面彻底分离**：`core-server` 只负责鉴权、参数校验、写任务记录、推送进度；耗时且高危的 Agent 2 生成与门禁校验拆为独立的 `coding-worker` 服务。
- **全流程异步化 + SSE 推送**：用户点击生成后立即返回 `jobId`，前端通过 SSE（Server-Sent Events）实时接收状态：`排队中 → LLM 生成第 1 轮 → AST 检查 → tsc 检查 → SSR 验证 → 打包上传 → 预览就绪`。
- **代码校验沙箱化**：每次需要执行 `tsc`、`happy-dom` 渲染测试、双态 SSR 验证和打包时，都在隔离沙箱内执行，施加四道硬约束：
  1. **网络隔离**：禁止出网（`--network=none`），防止恶意代码外泄环境变量或发起 SSRF；
  2. **资源配额**：单次任务限制 CPU（如 1 vCPU）、内存（如 512MB）、执行超时（如 15s），防止死循环/OOM；
  3. **只读基座**：`node_modules`（`react`、`typescript`、`happy-dom`、`esbuild`）以只读层预装在沙箱镜像内，仅临时工作目录可写，跑完即销毁；
  4. **零敏感环境变量**：沙箱内不注入数据库密码、OSS AK/SK、LLM Key；编译产物由 Worker 宿主收集后统一上传 OSS。

#### 技术选型与理由

| 选型 | 为什么选它（Why） | 为什么不选替代方案（Why Not） |
| :--- | :--- | :--- |
| **Redis + BullMQ** | Node.js/NestJS 生态最成熟的队列方案，原生支持并发度控制、超时重试、任务进度事件（直接桥接 SSE）、死信队列。 | - **不选 Kafka / RabbitMQ 起步**：对当前任务吞吐量而言过于重型，运维复杂度高；Redis 同时还能承担缓存和分布式锁。<br>- **不选 HTTP 同步等待**：LLM 多轮自愈 + 编译常超过 30~60s，极易触发网关超时，且无法展示中间进度。 |
| **短生命周期容器沙箱（Docker + gVisor / 云沙箱 E2B / 阿里云 FC）** | 真正的操作系统级隔离，既能安全跑 `tsc` / `esbuild` 又能跑 `happy-dom` + SSR，冷启动配合预热容器池可控制在百毫秒级。 | - **不选 Node `vm` / `vm2`**：历史上存在大量逃逸漏洞（`vm2` 已废弃），且共享主进程内存，一个 `while(true)` 就能卡死整个主服务。<br>- **不选 `isolated-vm`**：无法直接运行完整的 `tsc` 和复杂 DOM/SSR 校验生态，改造成本极高。 |
| **SSE（Server-Sent Events）** | 单向服务端推流，原生基于 HTTP，穿透代理/网关简单，自动重连，完全满足 Agent 生成进度播报需求。 | - **不选 WebSocket**：进度推送无需双向全双工通信，WebSocket 在负载均衡和心跳维护上成本更高。 |

---

### 模块三：远程组件动态编译与运行时加载（Remote Material Runtime）

#### 改造方案
这是实现**“线上免发版、秒级预览与搭建”**最核心的一环：
1. **沙箱内即时构建（Build）**：
   - 组件通过四重门禁后，在沙箱内用 `esbuild` 将封装后的 `.tsx` 编译为浏览器原生可执行的 **ESM 单文件**（`.mjs`），产物体积通常仅几 KB。
   - **关键点：共享宿主 `React`**：将 `react` 设为 external，通过统一包装格式导出工厂函数（如 `export default { manifest, createRenderer(React) { ... } }`），或配合浏览器 Import Maps 共享宿主 React 实例，彻底避免多份 React 导致的 Hooks 报错。
   - 按内容哈希命名上传至 OSS/CDN（如 `https://cdn.xxx.com/materials/SearchFilterBar/draft-a1b2c3.mjs`），开启强缓存（`Cache-Control: public, max-age=31536000, immutable`）。
2. **前端动态加载器（`RemoteMaterialLoader`）**：
   - 替换当前 [dev-drafts.ts](file:///Users/fzx/Desktop/code/flash-campaign-engine/packages/ui-materials/src/design/dev-drafts.ts) 的 `import.meta.glob`。
   - 当编辑器或预览页打开某个 `PageSchema` 时，扫描页面中所有 `design.*` 类型，找出本地未注册的组件版本，批量向后端换取 `{ type, manifest, bundleUrl }`。
   - 前端通过 `await import(/* @vite-ignore */ bundleUrl)` 拉取模块，注入宿主 `React` 后调用现有的 `installDesignRelease` / `installDesignDraft` 注册进 `materialRegistry`，随即触发 `PageRenderer` 渲染。
   - 配合前端 React `ErrorBoundary` 包裹每个远程组件，单个草稿渲染崩溃不会导致整个画布白屏。

#### 技术选型与理由

| 选型 | 为什么选它（Why） | 为什么不选替代方案（Why Not） |
| :--- | :--- | :--- |
| **`esbuild` 编译 + 原生 ESM + CDN** | 1. 编译单文件仅需 **20~80ms**，极适合交互式 Agent 流水线；<br>2. 契合本项目“无第三方 npm 依赖、单函数组件”的协议优势，产物极小；<br>3. 浏览器原生支持动态 `import(url)`，零框架锁定，调试直观。 | - **不选 Webpack Module Federation**：构建慢（秒级）、配置重、版本共享协商复杂，适合大型微前端应用，对单文件低代码物料杀鸡用牛刀。<br>- **不选浏览器端 Babel/Sucrase 实时编译**：客户端加载编译器体积大（数 MB）、性能差，且无法在发布前做严格编译门禁。<br>- **不选每次生成触发前端 CI 全量发版**：耗时分钟级，完全破坏运营实时预览与迭代体验。 |

---

### 模块四：独立预览沙箱与双轨发布治理

#### 改造方案
1. **运营预览安全隔离（防 XSS）**：
   - 草稿态组件尚未经过人工 Code Review，严禁直接在运营后台主域名下运行（防止脚本窃取主站 Cookie/Token）。
   - 将画布渲染器与预览页单独部署在一个**无敏感 Cookie 的独立子域名**（如 `preview-sandbox.example.com`），运营后台通过 `<iframe sandbox="allow-scripts">` 嵌入，双方仅通过严格校验 `origin` 的 `window.postMessage` 同步 `PageSchema`、选中节点和属性变更。
   - 独立子域名配置严格 CSP（`script-src 'self' https://cdn.xxx.com; connect-src 'none'`），草稿代码即使逃逸也无法外发请求。
2. **双轨发布流（兼顾敏捷与规范）**：
   - **路径 A：远程物料直接发布（默认，面向营销活动页）**
     - 运营/研发在预览台验收通过 → 点击“发布组件” → 沙箱执行最终一次全量复验（Typecheck + SSR + Prop 灵敏度）→ 将产物固化为不可变正式版 `Key@vN.mjs` 上传正式 CDN 目录，写入 DB Registry。
     - 运营发布活动页时生成 `PageRelease` 快照，锁定页面 Schema 与全量组件版本，C 端按快照加载（或服务端预渲染静态 HTML 推送 CDN）。
   - **路径 B：GitOps 自动提 PR（按需，面向高复用核心组件）**
     - 对跨多场大促高频复用的组件，提供“沉淀至核心代码库”按钮：服务端调用 GitHub/GitLab API 自动创建分支、提交 `Key_vN.tsx` + 契约单测并发起 PR；研发 Review 合入后由 CI 自动构建发布，保持核心代码库整洁。

#### 技术选型与理由

| 选型 | 为什么选它（Why） | 为什么不选替代方案（Why Not） |
| :--- | :--- | :--- |
| **独立子域名 `iframe` + CSP** | 浏览器原生同源策略提供最强前端隔离，改造量极小（复用现有 `PageRenderer` 即可打出一个轻量的 `preview-runtime` 入口）。 | - **不选同域直接渲染**：AI 生成代码一旦出现恶意/异常脚本，可直接操作后台接口或窃取管理员凭证。<br>- **不选纯 Shadow DOM**：仅隔离样式，完全不隔离 JS 执行上下文与 Cookie。 |
| **路径 A + 路径 B 双轨制** | 既保留营销活动“当日出稿、当日上线”的敏捷性，又满足研发团队对核心基础资产 Code Review 和 Git 追溯的诉求。 | - **不选强制全部走 Git PR 才能预览/上线**：运营每次改一个活动弹窗都要等研发评审、CI 发版，直接抵消双 Agent 带来的提效价值。 |

---

### 模块五：静态资源持久化、鉴权与可观测性

#### 改造方案
- **Figma 图片资产转存**：保留现有 [asset-storage.service.ts](file:///Users/fzx/Desktop/code/flash-campaign-engine/apps/core-server/src/assets/asset-storage.service.ts) 的 SHA-256 去重设计，将底层实现从本地磁盘切换为 **S3 兼容协议（AWS S3 / 阿里云 OSS / 私有化 MinIO）**，解决 Figma 临时图片 URL 过期问题并提供 CDN 加速。
- **鉴权与 RBAC**：移除 `LocalDesignAccess`，接入公司统一认证（OIDC / OAuth2），划分最小权限角色：
  - **设计/运营**：导入 Figma、触发草稿生成、画布搭建、预览测试、发布活动页；
  - **前端研发/管理员**：审核草稿源码、批准组件发布至正式物料库、触发 Git PR 沉淀、查看评测与成本大盘。
- **可观测与评测闭环**：将当前写入本地 `design-work/*.run.json` 的执行轨迹落入数据库，结合结构化日志与指标监控，持续观测：
  - Agent 1 四态判定采纳率（人工覆写率）；
  - Agent 2 门禁一次通过率、各阶段报错分布（AST / TSC / SSR）、平均耗时与 Token 成本；
  - 组件上线前的人工修改率（`editDiffRatio`）。

---

## 4. 现有代码库改造映射清单

为最大限度复用现有代码，建议采用**“先抽接口、再换实现”**的策略，保留本地模式供研发单机调试，线上通过环境变量切换为云实现：

| 包 / 应用 | 现状模块 | 改造动作 |
| :--- | :--- | :--- |
| `packages/schema-protocol` | `DesignContract`、`PageSchema` | 扩展 `RemoteMaterialMeta`（增加 `bundleUrl`、`status`、`integrityHash`、`createdBy`），新增 `PageReleaseSchema` 锁定组件版本快照。 |
| `packages/ui-materials` | `dev-drafts.ts`、`renderers.tsx` | 抽离 `RemoteMaterialLoader`（基于 CDN ESM 动态加载 + 内存缓存 + `ErrorBoundary`）；新增 `preview-runtime` 独立入口用于子域名 iframe 渲染。 |
| `apps/core-server` | `LocalStoreService` | 抽离 `PageRepository` / `EvalRepository` 接口，新增 PostgreSQL 实现。 |
| `apps/core-server` | `AssetStorageService` | 抽离 `ObjectStorageProvider` 接口，新增 S3/OSS 实现（同时承载图片与编译后的 `.mjs`）。 |
| `apps/core-server` | `CodingAgentService` | 拆分为两块：<br>1. `MaterialRegistryService`（查 DB + `pgvector`，替换 `listLibrary` / `resolveBaseComponentContext`）；<br>2. 独立部署包 `apps/coding-worker`（消费 BullMQ + 调用沙箱执行校验与 `esbuild` 打包）。 |
| `apps/core-server` | `DesignController` | 移除 `LocalDesignAccess` 接入 SSO/RBAC；生成与发布接口改为异步提交任务 + `GET /api/design/jobs/:id/events` SSE 推送。 |
| `apps/editor-studio` | `workbench` / 画布渲染 | 1. 接入 SSE 任务进度面板；<br>2. 画布渲染切换为独立子域名 iframe + `postMessage` 通信；<br>3. 组件面板从动态 Registry 拉取并按需加载远程草稿/正式组件。 |

---

## 5. 分阶段落地路线图

为了控制改造风险，建议分三阶段上线，每阶段都可独立交付验收：

### Phase 1：存储与动态加载解耦（MVP 可部署测试环境，约 1~2 周）
- **目标**：彻底脱离本地磁盘与 Vite HMR，能够以容器形态部署到测试/预发环境供内部运营试用。
- **核心任务**：
  1. 接入 PostgreSQL + S3/OSS，完成页面、图片、组件元数据与源码入库；
  2. 集成 `esbuild`，将校验通过的草稿编译为 ESM 上传 OSS；
  3. 改造 `editor-studio` 与 `PageRenderer`，支持按 `bundle_url` 动态加载草稿和正式组件；
  4. 替换 `LocalDesignAccess` 为登录鉴权，移除 `.publish-lock` 改为 DB 唯一约束。
- **验收标准**：重启容器数据不丢失；新生成的组件无需重启或重新构建前端，运营刷新页面即可在搭建台拖入并配置属性。

### Phase 2：沙箱隔离与异步并发化（生产可用版，约 2 周）
- **目标**：满足多人并发使用、安全隔离与稳定的生产 SLA。
- **核心任务**：
  1. 引入 Redis + BullMQ，将 Coding Agent 拆出为独立 `coding-worker`；
  2. 编译、`tsc`、SSR/HappyDOM 验证迁移至无网络隔离容器沙箱（或云沙箱）；
  3. 前端接入 SSE 实时展示多轮自愈进度；
  4. 预览与画布迁移至独立子域名 `iframe` + CSP 沙箱。
- **验收标准**：多用户同时生成组件互不阻塞；在生成代码中人为注入死循环、外网请求或读取环境变量，均被沙箱拦截且不影响主服务与其他用户。

### Phase 3：规模化治理与研发沉淀（平台化演进，持续迭代）
- **目标**：支持组件库增长到数百/上千个，打通研发资产沉淀与质量闭环。
- **核心任务**：
  1. 开启 `pgvector` 语义检索，解决大组件库下 Agent 1 的上下文膨胀与召回精度问题；
  2. 接入 GitHub/GitLab API，支持一键将高频组件自动提 PR 沉淀到正式前端仓库；
  3. 落地 `PageRelease` 静态快照发布与 C 端 CDN 分发；
  4. 上线线上 Evals 与成本监控大盘（追踪门禁一次通过率、Token 消耗、`editDiffRatio`）。
