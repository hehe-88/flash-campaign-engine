-- Flash Campaign Engine: PostgreSQL 16 + pgvector 生产初始化 DDL
-- 对应技术方案文档 docs/ONLINE_UPGRADE_TECHNICAL_SPEC.md §3.1

CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "vector";

-- 1. 组件逻辑主表（记录组件元信息与最新版本指针）
CREATE TABLE IF NOT EXISTS materials (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  component_key   VARCHAR(64) NOT NULL UNIQUE,
  kind            VARCHAR(16) NOT NULL DEFAULT 'design',
  title           VARCHAR(128) NOT NULL,
  category        VARCHAR(32) NOT NULL DEFAULT 'interactive',
  latest_version  INT NOT NULL DEFAULT 0,
  tags            TEXT[] NOT NULL DEFAULT '{}',
  created_by      VARCHAR(64) NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. 组件版本不可变表（替代本地 drafts/ 与 published/index.ts）
CREATE TABLE IF NOT EXISTS material_versions (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  component_key     VARCHAR(64) NOT NULL REFERENCES materials(component_key),
  version           INT,
  draft_tag         VARCHAR(64),
  status            VARCHAR(16) NOT NULL,
  base_type         VARCHAR(128),
  manifest_json     JSONB NOT NULL,
  source_code       TEXT NOT NULL,
  bundle_url        TEXT NOT NULL,
  bundle_integrity  VARCHAR(128) NOT NULL,
  verification_json JSONB NOT NULL,
  edit_diff_ratio   REAL NOT NULL DEFAULT 0,
  embedding         vector(1536),
  created_by        VARCHAR(64) NOT NULL,
  published_by      VARCHAR(64),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at      TIMESTAMPTZ,

  CONSTRAINT uq_material_published_ver UNIQUE (component_key, version),
  CONSTRAINT uq_material_draft_tag UNIQUE (component_key, draft_tag),
  CONSTRAINT chk_status_ver CHECK (
    (status = 'draft' AND draft_tag IS NOT NULL AND version IS NULL) OR
    (status IN ('published', 'archived') AND version IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_mv_status_key ON material_versions (status, component_key);
CREATE INDEX IF NOT EXISTS idx_mv_manifest_gin ON material_versions USING GIN (manifest_json jsonb_path_ops);
CREATE INDEX IF NOT EXISTS idx_mv_embedding_hnsw ON material_versions
  USING hnsw (embedding vector_cosine_ops) WHERE status = 'published';

-- 3. 页面草稿表（替代 storage/data/pages.json，内置乐观锁 revision）
CREATE TABLE IF NOT EXISTS pages (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug            VARCHAR(128) NOT NULL UNIQUE,
  title           VARCHAR(256) NOT NULL,
  draft_schema    JSONB NOT NULL,
  design_meta     JSONB,
  live_release_id UUID,
  revision        INT NOT NULL DEFAULT 1,
  created_by      VARCHAR(64) NOT NULL,
  updated_by      VARCHAR(64) NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pages_schema_gin ON pages USING GIN (draft_schema jsonb_path_ops);

-- 4. 页面不可变发布快照表
CREATE TABLE IF NOT EXISTS page_releases (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  page_id         UUID NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  slug            VARCHAR(128) NOT NULL,
  release_no      INT NOT NULL,
  schema_snapshot JSONB NOT NULL,
  materials_lock  JSONB NOT NULL,
  published_by    VARCHAR(64) NOT NULL,
  published_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_page_release_no UNIQUE (page_id, release_no)
);

CREATE INDEX IF NOT EXISTS idx_page_releases_slug ON page_releases (slug, release_no DESC);

-- 5. Agent 异步任务与轨迹表（替代 design-work/*.run.json）
CREATE TABLE IF NOT EXISTS coding_jobs (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_type          VARCHAR(24) NOT NULL,
  status            VARCHAR(24) NOT NULL,
  stage             VARCHAR(32) NOT NULL DEFAULT 'queued',
  component_key     VARCHAR(64) NOT NULL,
  payload_json      JSONB NOT NULL,
  result_version_id UUID REFERENCES material_versions(id),
  result_json       JSONB,
  traces_json       JSONB NOT NULL DEFAULT '[]',
  verification_json JSONB,
  model_name        VARCHAR(64),
  attempts          INT NOT NULL DEFAULT 0,
  total_ms          INT,
  error_message     TEXT,
  created_by        VARCHAR(64) NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_jobs_status_created ON coding_jobs (status, created_at DESC);

-- 6. 平台评测记录表（替代 storage/data/eval-runs.json）
CREATE TABLE IF NOT EXISTS eval_runs (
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
CREATE TABLE IF NOT EXISTS assets (
  sha256       CHAR(32) PRIMARY KEY,
  object_key   TEXT NOT NULL,
  cdn_url      TEXT NOT NULL,
  content_type VARCHAR(64) NOT NULL,
  size_bytes   INT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
