# `flash-campaign-engine` 现有架构线上化升级技术方案（Technical Spec）

> **文档定位**：[PRODUCTION_DEPLOYMENT_ARCHITECTURE.md](file:///Users/fzx/Desktop/code/flash-campaign-engine/docs/PRODUCTION_DEPLOYMENT_ARCHITECTURE.md) 定义了宏观架构与选型思路；本文档为**工程落地级技术方案（RFC）**，给出数据库表结构（DDL）、端口接口抽象、API/SSE 协议、沙箱执行契约、远程组件编译与动态加载实现、安全预览协议、存量数据迁移及灰度回滚方案，用于直接指导研发排期与编码改造。

---

## 1. 升级目标与设计原则

### 1.1 升级目标
将当前“本机文件系统 + 主进程直跑代码 + Vite 本地热更新”的单机原型，升级为**无状态、多副本可水平扩展、安全隔离、免前端发版即可预览发布**的线上生产系统。

### 1.2 核心工程原则
1. **双模式兼容（不破坏本地开发体验）**：通过依赖注入与环境变量开关（`STORAGE_MODE=local|cloud`、`EXECUTION_MODE=local|queue`、`MATERIAL_LOAD_MODE=dev-glob|remote-esm`），保留本地零中间件调试能力，线上无痛切到云实现。
2. **协议零破坏**：保留现有 `@flash/schema-protocol` 中的 `DesignContract`、`PageSchema` 与 [COMPONENT_PROTOCOL_SPEC](file:///Users/fzx/Desktop/code/flash-campaign-engine/apps/core-server/src/design/coding-agent.service.ts#L55-L69)，仅做向后兼容扩展。
3. **版本不可变（Immutable Release）**：所有已发布的组件版本（`design.Key@vN`）与活动页发布快照（`PageRelease`）一经发布永不覆写，确保历史线上活动页 100% 稳定。
4. **纵深安全防御**：AI 生成代码在**服务端（无网容器沙箱）**与**客户端（独立子域名 iframe + CSP）**双端隔离。

---

## 2. 升级后 Monorepo 目录与部署拓扑

### 2.1 目录演进（增量新增，最小改动现有结构）

```text
flash-campaign-engine/
├── apps/
│   ├── core-server/              # [改造] 控制面 API：无状态多副本，去除本地磁盘与主进程代码执行
│   ├── coding-worker/            # [新增] 执行面 Worker：消费 BullMQ，驱动 LLM 自愈与沙箱 Runner
│   ├── sandbox-runner/           # [新增] 极简沙箱镜像入口：仅执行 AST / tsc / SSR / HappyDOM / esbuild
│   ├── editor-studio/            # [改造] 运营/研发搭建台：接 SSO、SSE 任务流、iframe 预览通信
│   └── preview-runtime/          # [新增] 独立子域名预览与 C 端渲染运行时（静态部署，无主站 Cookie）
├── packages/
│   ├── schema-protocol/          # [扩展] 新增 RemoteMaterialMeta / CodingJob / PageRelease 契约
│   └── ui-materials/             # [改造] 新增 RemoteMaterialLoader，保留本地 dev-drafts 兼容层
└── scripts/
    └── migrate-local-to-cloud.ts # [新增] 存量本地数据（published/pages/assets）一次性迁移脚本
```

### 2.2 生产部署拓扑

```mermaid
flowchart LR
    CDN["CDN + OSS/S3\n(静态前端 / 切图 / 远程组件 .mjs)"]
    Ingress["Nginx / API Gateway\nTLS + 限流 + 路由分发"]

    subgraph K8s["容器集群 (Kubernetes / ECS)"]
        API["core-server\n(无状态 >= 2 副本)"]
        Worker["coding-worker\n(按队列堆积弹性扩缩)"]
        Sandbox["sandbox-runner 沙箱池\n(--network=none, 只读镜像)"]
    end

    subgraph Infra["托管云基础设施"]
        PG[("PostgreSQL 16\n+ pgvector")]
        Redis[("Redis 7\nBullMQ + 缓存")]
    end

    User["运营/研发浏览器"] -->|"studio.example.com"| CDN
    User -->|"preview-sandbox.example.com (iframe)"| CDN
    User -->|"api.example.com (REST + SSE)"| Ingress --> API
    API <--> PG
    API <--> Redis
    API -->|"切图上传"| CDN
    Worker <--> Redis
    Worker <--> PG
    Worker <-->|"本地 IPC / 容器调度"| Sandbox
    Worker -->|"上传编译后 .mjs"| CDN
```

---

## 3. 数据库 Schema 设计（PostgreSQL + pgvector）

> **存储选型说明**：默认采用 PostgreSQL 16 + `pgvector`（单库同时解决事务版本锁、`JSONB` 倒排索引与组件向量召回）。若生产基础设施强约束仅允许 MySQL，可将 `embedding` 检索抽象为 `IVectorSearchAdapter` 外挂 Qdrant/ES，其余表结构通过 Prisma/Drizzle 无痛切换。

### 3.1 核心建表 DDL

```sql
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "vector";

-- 1. 组件逻辑主表（记录组件元信息与最新版本指针）
CREATE TABLE materials (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  component_key   VARCHAR(64) NOT NULL UNIQUE,          -- 如 SearchFilterBar
  kind            VARCHAR(16) NOT NULL DEFAULT 'design',-- 'builtin' | 'design'
  title           VARCHAR(128) NOT NULL,
  category        VARCHAR(32) NOT NULL DEFAULT 'interactive',
  latest_version  INT NOT NULL DEFAULT 0,
  tags            TEXT[] NOT NULL DEFAULT '{}',
  created_by      VARCHAR(64) NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. 组件版本不可变表（替代本地 drafts/ 与 published/index.ts）
CREATE TABLE material_versions (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  component_key     VARCHAR(64) NOT NULL REFERENCES materials(component_key),
  version           INT,                                -- 草稿为 NULL；正式发布为 1,2,3...
  draft_tag         VARCHAR(64),                        -- 草稿唯一标识，如 draft-8f3a1c
  status            VARCHAR(16) NOT NULL,               -- 'draft' | 'published' | 'archived'
  base_type         VARCHAR(128),                       -- modify_existing 时的基线版本，如 design.Foo@1
  manifest_json     JSONB NOT NULL,                     -- 完整 DesignContract
  source_code       TEXT NOT NULL,                      -- 完整封装后的 TSX 源码
  bundle_url        TEXT NOT NULL,                      -- OSS/CDN 上的 .mjs 产物 URL
  bundle_integrity  VARCHAR(128) NOT NULL,              -- sha256-... 用于子资源完整性校验
  verification_json JSONB NOT NULL,                     -- 四重门禁报告 (SSR / Prop敏感度 / HappyDOM)
  edit_diff_ratio   REAL NOT NULL DEFAULT 0,            -- 发布前人工修改率
  embedding         vector(1536),                       -- purpose + title + fields 语义向量
  created_by        VARCHAR(64) NOT NULL,
  published_by      VARCHAR(64),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at      TIMESTAMPTZ,

  -- 替代本地 .publish-lock：数据库级原子防并发冲突
  CONSTRAINT uq_material_published_ver UNIQUE (component_key, version),
  CONSTRAINT uq_material_draft_tag UNIQUE (component_key, draft_tag),
  CONSTRAINT chk_status_ver CHECK (
    (status = 'draft' AND draft_tag IS NOT NULL AND version IS NULL) OR
    (status IN ('published', 'archived') AND version IS NOT NULL)
  )
);

CREATE INDEX idx_mv_status_key ON material_versions (status, component_key);
CREATE INDEX idx_mv_manifest_gin ON material_versions USING GIN (manifest_json jsonb_path_ops);
CREATE INDEX idx_mv_embedding_hnsw ON material_versions
  USING hnsw (embedding vector_cosine_ops) WHERE status = 'published';

-- 3. 页面草稿表（替代 storage/data/pages.json）
CREATE TABLE pages (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug          VARCHAR(128) NOT NULL UNIQUE,
  title         VARCHAR(256) NOT NULL,
  draft_schema  JSONB NOT NULL,                         -- 当前编辑器中的 PageSchema
  design_meta   JSONB,                                  -- Agent 1 分析报告与 Figma 来源元信息
  live_release_id UUID,                                 -- 当前线上生效的发布快照
  revision      INT NOT NULL DEFAULT 1,                 -- 乐观锁版本号，防多人编辑覆盖
  created_by    VARCHAR(64) NOT NULL,
  updated_by    VARCHAR(64) NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_pages_schema_gin ON pages USING GIN (draft_schema jsonb_path_ops);

-- 4. 页面不可变发布快照表（保障 C 端零故障）
CREATE TABLE page_releases (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  page_id         UUID NOT NULL REFERENCES pages(id),
  release_no      INT NOT NULL,
  schema_snapshot JSONB NOT NULL,                       -- 锁定后的 PageSchema（不含任何 @draft）
  materials_lock  JSONB NOT NULL,                       -- {"design.Foo@1": {"bundleUrl": "...", "integrity": "..."}}
  published_by    VARCHAR(64) NOT NULL,
  published_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_page_release_no UNIQUE (page_id, release_no)
);

-- 5. Agent 异步任务与轨迹表（替代 design-work/*.run.json）
CREATE TABLE coding_jobs (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_type          VARCHAR(24) NOT NULL,               -- 'generate_draft' | 'publish_material' | 'git_pr'
  status            VARCHAR(24) NOT NULL,               -- 'queued' | 'running' | 'succeeded' | 'failed'
  stage             VARCHAR(32) NOT NULL DEFAULT 'queued',
  component_key     VARCHAR(64) NOT NULL,
  payload_json      JSONB NOT NULL,                     -- ComponentTask / targetVersionId
  result_version_id UUID REFERENCES material_versions(id),
  traces_json       JSONB NOT NULL DEFAULT '[]',        -- 每轮 AST/TSC/SSR 诊断轨迹
  model_name        VARCHAR(64),
  attempts          INT NOT NULL DEFAULT 0,
  total_ms          INT,
  error_message     TEXT,
  created_by        VARCHAR(64) NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_jobs_status_created ON coding_jobs (status, created_at DESC);

-- 6. 平台评测记录表（替代 storage/data/eval-runs.json）
CREATE TABLE eval_runs (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  suite        VARCHAR(64) NOT NULL,
  model        VARCHAR(64) NOT NULL,
  overall_pass BOOLEAN NOT NULL,
  pass_rate    REAL NOT NULL,
  total_ms     INT NOT NULL,
  stages_json  JSONB NOT NULL,
  diagnosis    TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 7. 静态资源索引表（Figma 切图去重转存）
CREATE TABLE assets (
  sha256       CHAR(32) PRIMARY KEY,
  object_key   TEXT NOT NULL,
  cdn_url      TEXT NOT NULL,
  content_type VARCHAR(64) NOT NULL,
  size_bytes   INT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

---

## 4. 后端控制面重构设计（`apps/core-server`）

### 4.1 端口接口抽象（Hexagonal Ports）
在 `apps/core-server/src/ports/` 下定义 4 个核心抽象接口，在 [app.module.ts](file:///Users/fzx/Desktop/code/flash-campaign-engine/apps/core-server/src/app.module.ts) 中按 `STORAGE_MODE` / `EXECUTION_MODE` 动态装配 Provider：

```ts
// 1. 物料注册中心端口（替代 coding-agent.service.ts 中的本地目录扫描与 fs 读写）
export interface IMaterialRegistryRepository {
  listCatalog(query?: { status?: 'published' | 'draft'; limit?: number }): Promise<MaterialCatalogItem[]>;
  searchSimilarPublished(queryText: string, topK: number): Promise<MaterialCatalogItem[]>;
  getVersionByType(materialType: string): Promise<MaterialVersionRecord | null>;
  getVersionsByTypes(materialTypes: string[]): Promise<Record<string, RemoteMaterialMeta>>;
  createDraftVersion(input: CreateDraftVersionInput): Promise<MaterialVersionRecord>;
  promoteDraftToPublished(input: PromoteDraftInput): Promise<MaterialVersionRecord>;
}

// 2. 对象存储端口（替代 asset-storage.service.ts 的本地 storage/assets）
export interface IObjectStorageService {
  putObject(params: {
    key: string;
    body: Buffer | string;
    contentType: string;
    cacheControl?: string;
  }): Promise<{ key: string; cdnUrl: string }>;
  headObject(key: string): Promise<boolean>;
}

// 3. 页面与评测存储端口（替代 local-store.service.ts）
export interface IPageRepository {
  listPages(): Promise<PageSummary[]>;
  getBySlug(slug: string): Promise<PageRecord | null>;
  saveDraftWithOptimisticLock(slug: string, expectedRevision: number, patch: PagePatch): Promise<PageRecord>;
  createReleaseSnapshot(slug: string, actor: string): Promise<PageReleaseRecord>;
}

// 4. Coding 任务派发器（本地直跑 vs 线上 BullMQ）
export interface ICodingJobDispatcher {
  enqueueGenerate(task: ComponentTask, actor: string, opts?: { template?: string }): Promise<{ jobId: string }>;
  enqueuePublish(draftVersionId: string, actor: string, editedSource?: string): Promise<{ jobId: string }>;
  subscribeProgress(jobId: string): AsyncIterable<CodingJobProgressEvent>;
}
```

### 4.2 HTTP API 与 SSE 契约升级清单

对照现有控制器端点，保持核心路径向后兼容，将长耗时写操作升级为异步任务模式：

| 现有接口 | 改造策略 | 线上契约变更说明 |
| :--- | :--- | :--- |
| `GET /api/design/library` | **保留并升级** | 数据源从本地 FS 改为 `IMaterialRegistryRepository.listCatalog()`，返回包含 `bundleUrl` 与 `integrity` 的清单。 |
| `POST /api/design/figma` | **保留并升级** | 1. 内存 `Map` 缓存改为 **Redis 缓存**（TTL 10min，跨副本共享）；<br>2. 切图经 `IObjectStorageService` 转存 OSS/CDN，避免 Figma 外链 30 天失效。 |
| `POST /api/design/analyze` | **保留并升级** | Agent 1 检索策略：组件数 `< 50` 读 Redis 全量 Manifest；`≥ 50` 走 `searchSimilarPublished(topK=15)` 召回候选。 |
| `POST /api/design/generate` | **改造为异步** | **原**：同步等待 30~90s 返回源码。<br>**现**：写入 `coding_jobs` + 投递 BullMQ，立即返回 `202 Accepted { jobId }`。 |
| `POST /api/design/publish` | **改造为异步** | **原**：写本地 `published/` + 改 `index.ts`。<br>**现**：入参为 `{ draftVersionId, editedSource? }`，校验通过后在事务内递增 `materials.latest_version` 并发布不可变 CDN 产物，返回 `202 { jobId }`。 |
| `GET /api/design/jobs/:jobId` | **新增** | 查询任务当前状态、诊断轨迹与产出 `materialVersion`。 |
| `GET /api/design/jobs/:jobId/events` | **新增（SSE）** | `text/event-stream` 实时推送进度事件（`stage`、`attempt`、`diagnostic`、`done`）。 |
| `POST /api/design/materials/resolve` | **新增** | 前端按页面引用批量查询：`{ types: ["design.Foo@1", "design.Bar@draft-a1b2"] }` → 返回 `{ [type]: { manifest, bundleUrl, integrity } }`。 |
| `POST /api/design/materials/:id/git-pr` | **新增（Phase 3）** | 研发触发将已发布组件通过 GitHub/GitLab API 自动建分支提交 TSX + 单测并发起 PR。 |
| `PUT /api/pages/:slug/draft` | **升级** | 增加 `expectedRevision` 乐观锁字段，多人冲突时返回 `409 Conflict`。 |
| `POST /api/pages/:slug/publish` | **新增** | 校验页面不含未发布 `@draft` 与未解决 `DesignGap`，锁定所有组件版本写入 `page_releases`。 |
| `GET /api/assets/:filename` | **废弃（线上）** | 线上图片与 `.mjs` 均直走 CDN 域名，不再穿透 `core-server`。 |

### 4.3 鉴权与权限控制（替换 `LocalDesignAccess`）
- 删除 [design.controller.ts](file:///Users/fzx/Desktop/code/flash-campaign-engine/apps/core-server/src/design/design.controller.ts#L64-L81) 中的 `LocalDesignAccess`（或仅在 `AUTH_MODE=local-bypass` 时启用）。
- 线上启用全局 `JwtAuthGuard`（对接企业 OIDC/SSO）+ `@Roles(...)` 细粒度权限：
  - `ops`（运营/设计）：允许 `figma`、`analyze`、`generate`（生成草稿）、`pages/*`（搭建与发布页面）。
  - `developer` / `admin`（前端研发/管理员）：额外拥有 `publish`（草稿转正式物料）、`git-pr`（提交代码仓）、`evals/run`。

---

## 5. 执行面 Worker 与隔离沙箱设计（`apps/coding-worker` & `apps/sandbox-runner`）

### 5.1 为什么把 Worker 和 Sandbox 拆成两层？
- **`coding-worker`（有网、持密钥）**：负责消费 BullMQ、调用大模型 API 进行最多 3 轮自愈、读写 PostgreSQL 与上传 OSS、向 Redis Pub/Sub 发布 SSE 进度事件。**绝不直接执行 AI 生成的代码**。
- **`sandbox-runner`（无网、零密钥）**：纯确定性校验与打包执行器，只接收 `stdin` 传来的源码与契约 JSON，在隔离容器内运行校验与编译，通过 `stdout` 返回验证报告与编译后的 JS 字符串。

### 5.2 Sandbox Runner 执行协议（JSON over stdin/stdout）

**输入（stdin）**：
```json
{
  "mode": "verify_and_bundle",
  "contract": { "key": "SearchFilterBar", "version": 1, "fields": [...] },
  "componentCode": "function Component(props: Props): React.ReactElement { ... }",
  "fullSource": "import React from 'react'; ..."
}
```

**沙箱内执行流水线（总超时 15s）**：
1. **AST 安全扫描**（复用现有 `validateComponentAst`）；
2. **`tsc --strict --noEmit`** 类型检查（复用预装的只读 `node_modules`）；
3. **编译校验包 & 动态执行四重门禁**：
   - 双态 SSR（`live` + `canvas`）渲染检查；
   - Prop 灵敏度校验（替换每个字段值校验 DOM 响应）；
   - `happy-dom` 交互冒烟测试；
4. **`esbuild` 编译浏览器远程 ESM 产物**（见第 6 节）；
5. **输出（stdout）**：
```json
{
  "ok": true,
  "verification": { "ssrDualModePassed": true, "propSensitivity": { "rate": 1 }, "interactionSmoke": { "passed": true } },
  "bundleCode": "export const manifest = ...; export function createRelease(React) { ... }",
  "bundleIntegrity": "sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU="
}
```

### 5.3 沙箱安全硬约束配置
无论是自建 Docker/gVisor 沙箱池还是云厂商沙箱，必须强制执行以下参数：

```bash
docker run --rm -i \
  --runtime=runsc \                  # 推荐 gVisor 强化内核隔离（无条件可先用标准 runc + seccomp）
  --network=none \                   # 严禁出网，杜绝 SSRF 与数据外泄
  --read-only \                      # 根文件系统只读
  --tmpfs /tmp/work:rw,noexec,nosuid,size=64m \
  --memory=512m --memory-swap=512m \ # 防止死循环/内存炸弹 OOM
  --cpus=1.0 \
  --pids-limit=64 \                  # 防止 fork 炸弹
  --user=10001:10001 \               # 非 root 用户
  flash/sandbox-runner:latest
```

> **性能优化（消除冷启动）**：`docker run` 单次拉起约 300~600ms，对于几秒级 LLM 生成完全可接受；若并发增大，可在 `coding-worker` 侧维护一个 3~5 个预热常驻容器池（每次执行使用全新 `/tmp/work/<uuid>` 并在结束后销毁，达到 N 次或超时即重建容器）。

---

## 6. 远程组件编译与运行时动态加载方案（核心核心）

### 6.1 为什么采用“工厂函数 ESM”而不是 Import Maps？
当前 [wrapComponentSource](file:///Users/fzx/Desktop/code/flash-campaign-engine/apps/core-server/src/design/coding-agent.service.ts#L437-L451) 生成的源码顶部有 `import React from 'react'`。如果直接把带裸模块 `import React from 'react'` 的 ESM 丢给浏览器，必须依赖页面全局配置 Import Maps，且不同宿主（编辑器、独立预览 iframe、C 端页面）容易发生 React 多实例导致 Hooks 报错。

**更稳健的方案：双编译目标（源码保持标准 TSX，浏览器产物编译为零依赖工厂 ESM）**。

在 `sandbox-runner` 中，使用 `esbuild` 将同一份通过 `tsc` 的 `componentCode` 包装并编译为浏览器产物：

```ts
// 1. 给 esbuild 的虚拟入口（浏览器目标）
const browserEntry = `
export const manifest = ${JSON.stringify(contract)};
const sample = ${JSON.stringify(sampleObj)};

export function createRelease(React) {
  ${componentCode}
  return {
    manifest,
    render: (values) => React.createElement(Component, Object.assign({}, sample, values)),
  };
}
`;

// 2. esbuild 配置（经典 JSX 转换，零外部 import！）
await esbuild.build({
  stdin: { contents: browserEntry, loader: 'tsx' },
  format: 'esm',
  target: 'es2020',
  jsx: 'transform',
  jsxFactory: 'React.createElement',
  jsxFragment: 'React.Fragment',
  minify: true,
  bundle: false, // 协议已禁止组件内 import，无需外部依赖打包
  write: false,
});
```

**此设计的 3 个关键优势**：
1. **产物零裸 `import`**：纯原生 ESM，在任何现代浏览器、任何 iframe、任何宿主构建工具中直接 `import(cdnUrl)` 即可执行，不依赖 Import Maps 或 Module Federation。
2. **100% 单实例 React**：宿主把自己的 `React` 传给 `mod.createRelease(React)`，`React.useState` 等 Hooks 绝不会冲突。
3. **源码与产物职责分离**：存入 DB 和未来提 Git PR 的仍是标准、人类可读的完整 TSX 源码；给浏览器跑的是 2~5KB 的极速 `.mjs`。

### 6.2 OSS/CDN 路径与缓存策略

```text
# 草稿产物（内容寻址，30 天生命周期自动清理）
oss://<bucket>/materials/drafts/<ComponentKey>/<draftTag>.mjs

# 正式产物（永久不可变，禁止覆盖写）
oss://<bucket>/materials/published/<ComponentKey>/v<version>.<hash8>.mjs
```
- 响应头统一设置：`Content-Type: application/javascript; charset=utf-8`、`Cache-Control: public, max-age=31536000, immutable`、`Access-Control-Allow-Origin: https://preview-sandbox.example.com`。

### 6.3 前端 `RemoteMaterialLoader` 设计（替代 `dev-drafts.ts`）

在 `packages/ui-materials/src/design/remote-loader.ts` 中新增统一加载器：

```ts
const loadedModules = new Map<string, Promise<void>>();

export async function ensureRemoteMaterialsLoaded(
  materialTypes: string[],
  resolver: (missingTypes: string[]) => Promise<Record<string, RemoteMaterialMeta>>,
): Promise<{ failed: Array<{ type: string; error: string }> }> {
  const missing = materialTypes.filter(
    (t) => t.startsWith('design.') && !materialRegistry.has(t),
  );
  if (missing.length === 0) return { failed: [] };

  const metas = await resolver(missing);
  const failed: Array<{ type: string; error: string }> = [];

  await Promise.all(
    Object.entries(metas).map(async ([type, meta]) => {
      const cacheKey = `${type}:${meta.bundleUrl}`;
      if (!loadedModules.has(cacheKey)) {
        const task = (async () => {
          // 1. 拉取并校验 integrity（可选 fetch + Blob URL 严格校验 sha256，或直接动态 import）
          const mod = (await import(/* @vite-ignore */ meta.bundleUrl)) as {
            createRelease?: (r: typeof React) => DesignRelease;
          };
          if (typeof mod.createRelease !== 'function') {
            throw new Error(`远程物料 ${type} 缺少 createRelease 导出`);
          }
          const release = mod.createRelease(React);
          if (meta.status === 'draft') {
            installDesignDraft(release, registerMaterialRenderer);
          } else {
            installDesignRelease(release, registerMaterialRenderer);
          }
        })();
        loadedModules.set(cacheKey, task);
      }
      try {
        await loadedModules.get(cacheKey);
      } catch (err) {
        loadedModules.delete(cacheKey);
        failed.push({ type, error: err instanceof Error ? err.message : String(err) });
      }
    }),
  );

  return { failed };
}
```
同时在 [PageRenderer.tsx](file:///Users/fzx/Desktop/code/flash-campaign-engine/packages/ui-materials/src/PageRenderer.tsx) 渲染每个 `design.*` 节点外层包裹 `<MaterialErrorBoundary>`，确保某个远程草稿异常时仅该区块降级为错误卡片，不拖垮整个编辑器。

---

## 7. 独立子域名预览沙箱与双轨发布协议

### 7.1 前端预览安全隔离（`apps/preview-runtime`）
- **部署域名**：独立子域名 `https://preview-sandbox.example.com`（与主后台 `https://studio.example.com` 不同源，不共享主域 Cookie；主站 Cookie 严禁设为 `.example.com` 泛域名）。
- **iframe 属性**：`<iframe src="https://preview-sandbox.example.com/canvas" sandbox="allow-scripts" />`（注意：**不给 `allow-same-origin`**，彻底隔离存储与脚本域）。
- **CSP 响应头**：
  ```http
  Content-Security-Policy: default-src 'none'; script-src 'self' https://cdn.example.com; style-src 'unsafe-inline'; img-src https://cdn.example.com data:; connect-src 'none'; frame-ancestors https://studio.example.com;
  ```
- **父子双向 `postMessage` 契约**（双方强制校验 `event.origin`）：
  - **Studio → Preview**：
    - `SYNC_PAGE_STATE`：`{ pageSchema, mode: 'canvas' | 'live', selectedNodeId, remoteMaterials: Record<type, RemoteMaterialMeta> }`
  - **Preview → Studio**：
    - `PREVIEW_READY`：子应用初始化完成，请求首次同步；
    - `NODE_SELECTED`：`{ nodeId }`（运营在画布点击选中某组件，通知右侧属性面板切换）；
    - `MATERIAL_LOAD_ERROR`：`{ type, message }`（渲染/加载异常实时反馈到工作台）。

### 7.2 组件与页面发布流程（双轨制）

```mermaid
sequenceDiagram
    participant Ops as 运营/研发 (Studio)
    participant API as core-server
    participant Worker as coding-worker + Sandbox
    participant OSS as OSS/CDN
    participant DB as PostgreSQL
    participant Git as GitLab/GitHub (可选)

    Ops->>API: 1. POST /api/design/publish { draftVersionId }
    API->>DB: 写入 coding_jobs (publish_material)
    API-->>Ops: 202 { jobId } + 建立 SSE
    Worker->>DB: 读取草稿源码与当前 latest_version
    Worker->>Worker: 沙箱复验 (AST + tsc + SSR + Prop灵敏度 + esbuild)
    Worker->>OSS: 上传不可变 published/<Key>/v<N>.<hash>.mjs
    Worker->>DB: 事务: latest_version+1, 插入 published 版本 (唯一索引防并发)
    Worker-->>Ops: SSE 推送 published 完成 (design.Key@N)

    opt 高价值通用组件沉淀代码仓 (路径 B)
        Ops->>API: POST /api/design/materials/:id/git-pr
        API->>Git: 创建分支 -> 提交 Key_vN.tsx + 测试 -> 发起 PR
        API-->>Ops: 返回 PR 链接
    end

    Ops->>API: 2. POST /api/pages/:slug/publish
    API->>DB: 校验无 @draft / DesignGap -> 生成 page_releases 不可变快照
    API-->>Ops: 返回 C 端活动页访问链接
```

---

## 8. 存量迁移、配置与灰度上线预案

### 8.1 存量本地数据迁移脚本（`scripts/migrate-local-to-cloud.ts`）
上线前执行一次幂等迁移脚本：
1. **迁移图片资产**：遍历 `storage/assets/*` 上传至 S3/OSS，写入 `assets` 表，并记录旧 URL（`http://localhost:4000/api/assets/...`）→ 新 CDN URL 映射表。
2. **迁移已发布组件**：扫描 `packages/ui-materials/src/design/published/*_v*.tsx`，依次送入 `sandbox-runner` 校验并编译为 `.mjs` 上传 OSS，写入 `materials` + `material_versions`（同步生成 `embedding`）。
3. **迁移历史页面与评测**：读取 `storage/data/pages.json` 与 `eval-runs.json`，将页面中的本地图片 URL 批量替换为新 CDN URL，写入 `pages` 与 `eval_runs` 表。

### 8.2 核心生产环境变量（`.env.production`）

```bash
# 运行模式开关
STORAGE_MODE=cloud                 # local | cloud
EXECUTION_MODE=queue               # local | queue
AUTH_MODE=oidc                     # local-bypass | oidc

# 数据与队列
DATABASE_URL=postgresql://user:pass@pg-host:5432/flash_campaign
REDIS_URL=redis://:pass@redis-host:6379/0

# 对象存储与 CDN
S3_ENDPOINT=https://oss-cn-hangzhou.aliyuncs.com
S3_BUCKET=flash-campaign-prod
S3_ACCESS_KEY_ID=...
S3_SECRET_ACCESS_KEY=...
CDN_BASE_URL=https://cdn.example.com

# 隔离预览与鉴权
PREVIEW_SANDBOX_ORIGIN=https://preview-sandbox.example.com
STUDIO_ORIGIN=https://studio.example.com
OIDC_ISSUER=https://sso.example.com
OIDC_CLIENT_ID=...

# LLM 与 Figma
FIGMA_ACCESS_TOKEN=...
LLM_API_BASE=...
LLM_API_KEY=...
LLM_MODEL=...
EMBEDDING_MODEL=text-embedding-3-small
```

### 8.3 灰度策略与回滚方案
1. **分阶段灰度**：
   - **灰度 1（内测环境）**：切 `STORAGE_MODE=cloud`，`EXECUTION_MODE=local`，先验证 DB、OSS 与远程 ESM 动态加载链路；
   - **灰度 2（预发环境）**：开启 `EXECUTION_MODE=queue` + 容器沙箱 + 独立预览子域名；
   - **灰度 3（生产放量）**：先对 1~2 个业务线的运营开放新活动页生成，监控 1 周门禁通过率、P95 延迟与渲染错误率后再全量开放。
2. **回滚机制**：
   - **组件级回滚**：因组件版本不可变，新版本 `design.Foo@2` 若出现线上视觉/交互问题，只需在页面中将节点类型切回 `design.Foo@1` 并重新发布快照，秒级恢复；
   - **页面级回滚**：`pages.live_release_id` 指向历史 `page_releases.id`，秒级回滚至上一稳定快照；
   - **服务级回滚**：`core-server` 与 `coding-worker` 均为无状态容器，数据库迁移遵循 Expand-and-Contract（只增不删旧列），代码可直接回滚上一个镜像 Tag。

---

## 9. 上线验收 Checklist

- [ ] **持久化验收**：重建所有 `core-server` 和 `coding-worker` 容器后，历史页面、图片、已发布组件及评测记录完整可用。
- [ ] **免发版预览验收**：在不重新构建前端的情况下，新生成一个草稿组件，运营刷新搭建台即可实时预览与编辑 Props。
- [ ] **并发与锁验收**：两个用户同时对同一组件发起发布，数据库唯一约束准确拦截冲突并返回明确提示，不产生脏数据。
- [ ] **服务端沙箱安全红队测试**：人为注入 `while(true){}`、`fetch('http://169.254.169.254/...')`、`process.env` 读取、`fs.readFileSync('/etc/passwd')`，确认 100% 在超时/无网/权限边界内被拦截，主服务零抖动。
- [ ] **前端沙箱安全红队测试**：人为在草稿组件中注入 `window.parent.document` 访问与 `fetch` 外发请求，确认被 `sandbox="allow-scripts"` 与 CSP 彻底阻断。
- [ ] **容错降级验收**：人为破坏某个远程组件的 `.mjs` URL 或抛出运行时异常，画布仅该区块显示降级错误卡片，其余区块与编辑器保存功能正常。
