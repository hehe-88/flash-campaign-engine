import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ConflictException, NotFoundException } from '@nestjs/common';
import type {
  MaterialLockEntry,
  PageReleaseSnapshot,
  WirePageData,
} from '@flash/schema-protocol';
import { REPO_ROOT } from '../storage/local-store.service.js';
import type { IPageRepository, StoredPageRecord } from './interfaces.js';
import type { ISqlExecutor } from './sql-client.js';

/**
 * 本地文件版页面与发布快照仓库（支持 revision 乐观锁与不可变 PageRelease 快照）
 */
export class LocalPageRepository implements IPageRepository {
  private readonly pagesFile: string;
  private readonly releasesFile: string;

  constructor(dataDir?: string) {
    const dir = dataDir ?? process.env.LOCAL_DATA_DIR ?? join(REPO_ROOT, 'storage/data');
    this.pagesFile = join(dir, 'pages.json');
    this.releasesFile = join(dir, 'page-releases.json');
  }

  private readJson<T>(filePath: string, fallback: T): T {
    if (!existsSync(filePath)) return fallback;
    try {
      return JSON.parse(readFileSync(filePath, 'utf8')) as T;
    } catch {
      return fallback;
    }
  }

  private writeJson(filePath: string, data: unknown): void {
    mkdirSync(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${randomUUID().slice(0, 8)}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    renameSync(tmp, filePath);
  }

  private normalizePage(raw: Partial<StoredPageRecord> & { id: string; slug: string; title: string }): StoredPageRecord {
    return {
      id: raw.id,
      slug: raw.slug,
      title: raw.title,
      draftSchema: raw.draftSchema,
      designMeta: raw.designMeta ?? null,
      liveReleaseId: raw.liveReleaseId ?? null,
      revision: typeof raw.revision === 'number' && raw.revision > 0 ? raw.revision : 1,
      createdBy: raw.createdBy ?? 'local-user',
      updatedBy: raw.updatedBy ?? 'local-user',
      createdAt: raw.createdAt ?? new Date().toISOString(),
      updatedAt: raw.updatedAt ?? new Date().toISOString(),
    };
  }

  async listPages(): Promise<StoredPageRecord[]> {
    const raw = this.readJson<Array<Partial<StoredPageRecord> & { id: string; slug: string; title: string }>>(
      this.pagesFile,
      [],
    );
    return raw.map((r) => this.normalizePage(r)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getBySlug(slug: string): Promise<StoredPageRecord | null> {
    const all = await this.listPages();
    return all.find((p) => p.slug === slug) ?? null;
  }

  async createPage(input: {
    slug: string;
    title: string;
    draftSchema: unknown;
    designMeta?: unknown;
    actor: string;
  }): Promise<StoredPageRecord> {
    const all = await this.listPages();
    if (all.some((p) => p.slug === input.slug)) {
      throw new ConflictException(`页面标识 "${input.slug}" 已存在`);
    }
    const now = new Date().toISOString();
    const record: StoredPageRecord = {
      id: randomUUID(),
      slug: input.slug,
      title: input.title,
      draftSchema: input.draftSchema,
      designMeta: input.designMeta ?? null,
      liveReleaseId: null,
      revision: 1,
      createdBy: input.actor,
      updatedBy: input.actor,
      createdAt: now,
      updatedAt: now,
    };
    all.unshift(record);
    this.writeJson(this.pagesFile, all);
    return record;
  }

  async updatePageDraft(
    slug: string,
    patch: { title?: string; draftSchema?: unknown; designMeta?: unknown; expectedRevision?: number },
    actor: string,
  ): Promise<StoredPageRecord | null> {
    const all = await this.listPages();
    const idx = all.findIndex((p) => p.slug === slug);
    if (idx < 0) return null;
    const current = all[idx]!;
    if (
      patch.expectedRevision !== undefined &&
      patch.expectedRevision !== current.revision
    ) {
      throw new ConflictException(
        `页面 "${slug}" 已被其他成员更新（期望版本 ${patch.expectedRevision}，当前版本 ${current.revision}），请刷新后重试`,
      );
    }

    const updated: StoredPageRecord = {
      ...current,
      title: patch.title ?? current.title,
      draftSchema: patch.draftSchema ?? current.draftSchema,
      designMeta: patch.designMeta !== undefined ? patch.designMeta : current.designMeta,
      revision: current.revision + 1,
      updatedBy: actor,
      updatedAt: new Date().toISOString(),
    };
    all[idx] = updated;
    this.writeJson(this.pagesFile, all);
    return updated;
  }

  async deletePage(slug: string): Promise<boolean> {
    const all = await this.listPages();
    const next = all.filter((p) => p.slug !== slug);
    if (next.length === all.length) return false;
    this.writeJson(this.pagesFile, next);
    return true;
  }

  async createReleaseSnapshot(input: {
    slug: string;
    schemaSnapshot: WirePageData;
    materialsLock: Record<string, MaterialLockEntry>;
    publishedBy: string;
  }): Promise<PageReleaseSnapshot> {
    const pages = await this.listPages();
    const idx = pages.findIndex((p) => p.slug === input.slug);
    if (idx < 0) {
      throw new NotFoundException(`页面 "${input.slug}" 不存在`);
    }
    const page = pages[idx]!;
    const releases = this.readJson<PageReleaseSnapshot[]>(this.releasesFile, []);
    const existingForPage = releases.filter((r) => r.pageId === page.id);
    const nextNo = existingForPage.length
      ? Math.max(...existingForPage.map((r) => r.releaseNo)) + 1
      : 1;

    const snapshot: PageReleaseSnapshot = {
      id: randomUUID(),
      pageId: page.id,
      slug: page.slug,
      releaseNo: nextNo,
      schemaSnapshot: input.schemaSnapshot,
      materialsLock: input.materialsLock,
      publishedBy: input.publishedBy,
      publishedAt: new Date().toISOString(),
    };
    releases.unshift(snapshot);
    this.writeJson(this.releasesFile, releases);

    pages[idx] = {
      ...page,
      liveReleaseId: snapshot.id,
      updatedAt: snapshot.publishedAt,
      updatedBy: input.publishedBy,
    };
    this.writeJson(this.pagesFile, pages);
    return snapshot;
  }

  async getLiveRelease(slug: string): Promise<PageReleaseSnapshot | null> {
    const page = await this.getBySlug(slug);
    if (!page?.liveReleaseId) return null;
    const releases = this.readJson<PageReleaseSnapshot[]>(this.releasesFile, []);
    return releases.find((r) => r.id === page.liveReleaseId) ?? null;
  }

  async listReleases(slug: string): Promise<PageReleaseSnapshot[]> {
    const releases = this.readJson<PageReleaseSnapshot[]>(this.releasesFile, []);
    return releases
      .filter((r) => r.slug === slug)
      .sort((a, b) => b.releaseNo - a.releaseNo);
  }
}

interface PgPageRow {
  id: string;
  slug: string;
  title: string;
  draft_schema: unknown;
  design_meta: unknown | null;
  live_release_id: string | null;
  revision: number;
  created_by: string;
  updated_by: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface PgReleaseRow {
  id: string;
  page_id: string;
  slug: string;
  release_no: number;
  schema_snapshot: WirePageData;
  materials_lock: Record<string, MaterialLockEntry>;
  published_by: string;
  published_at: Date | string;
}

function mapPageRow(row: PgPageRow): StoredPageRecord {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    draftSchema: row.draft_schema,
    designMeta: row.design_meta,
    liveReleaseId: row.live_release_id,
    revision: row.revision,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function mapReleaseRow(row: PgReleaseRow): PageReleaseSnapshot {
  return {
    id: row.id,
    pageId: row.page_id,
    slug: row.slug,
    releaseNo: row.release_no,
    schemaSnapshot: row.schema_snapshot,
    materialsLock: row.materials_lock,
    publishedBy: row.published_by,
    publishedAt: new Date(row.published_at).toISOString(),
  };
}

/**
 * 生产 PostgreSQL 页面与快照仓库实现
 */
export class PostgresPageRepository implements IPageRepository {
  constructor(private readonly sql: ISqlExecutor) {}

  async listPages(): Promise<StoredPageRecord[]> {
    const rows = await this.sql.query<PgPageRow>(
      `SELECT id, slug, title, draft_schema, design_meta, live_release_id, revision,
              created_by, updated_by, created_at, updated_at
       FROM pages ORDER BY updated_at DESC`,
    );
    return rows.map(mapPageRow);
  }

  async getBySlug(slug: string): Promise<StoredPageRecord | null> {
    const rows = await this.sql.query<PgPageRow>(
      `SELECT id, slug, title, draft_schema, design_meta, live_release_id, revision,
              created_by, updated_by, created_at, updated_at
       FROM pages WHERE slug = $1 LIMIT 1`,
      [slug],
    );
    return rows[0] ? mapPageRow(rows[0]) : null;
  }

  async createPage(input: {
    slug: string;
    title: string;
    draftSchema: unknown;
    designMeta?: unknown;
    actor: string;
  }): Promise<StoredPageRecord> {
    try {
      const rows = await this.sql.query<PgPageRow>(
        `INSERT INTO pages (slug, title, draft_schema, design_meta, created_by, updated_by)
         VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $5)
         RETURNING id, slug, title, draft_schema, design_meta, live_release_id, revision,
                   created_by, updated_by, created_at, updated_at`,
        [
          input.slug,
          input.title,
          JSON.stringify(input.draftSchema),
          input.designMeta !== undefined ? JSON.stringify(input.designMeta) : null,
          input.actor,
        ],
      );
      return mapPageRow(rows[0]!);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('23505') || msg.includes('unique')) {
        throw new ConflictException(`页面标识 "${input.slug}" 已存在`);
      }
      throw err;
    }
  }

  async updatePageDraft(
    slug: string,
    patch: { title?: string; draftSchema?: unknown; designMeta?: unknown; expectedRevision?: number },
    actor: string,
  ): Promise<StoredPageRecord | null> {
    const current = await this.getBySlug(slug);
    if (!current) return null;

    const targetTitle = patch.title ?? current.title;
    const targetSchema = patch.draftSchema ?? current.draftSchema;
    const targetMeta = patch.designMeta !== undefined ? patch.designMeta : current.designMeta;

    if (patch.expectedRevision !== undefined) {
      const rows = await this.sql.query<PgPageRow>(
        `UPDATE pages
         SET title = $2, draft_schema = $3::jsonb, design_meta = $4::jsonb,
             revision = revision + 1, updated_by = $5, updated_at = now()
         WHERE slug = $1 AND revision = $6
         RETURNING id, slug, title, draft_schema, design_meta, live_release_id, revision,
                   created_by, updated_by, created_at, updated_at`,
        [
          slug,
          targetTitle,
          JSON.stringify(targetSchema),
          targetMeta !== null ? JSON.stringify(targetMeta) : null,
          actor,
          patch.expectedRevision,
        ],
      );
      if (!rows[0]) {
        throw new ConflictException(
          `页面 "${slug}" 乐观锁冲突（期望版本 ${patch.expectedRevision}，当前版本 ${current.revision}）`,
        );
      }
      return mapPageRow(rows[0]);
    }

    const rows = await this.sql.query<PgPageRow>(
      `UPDATE pages
       SET title = $2, draft_schema = $3::jsonb, design_meta = $4::jsonb,
           revision = revision + 1, updated_by = $5, updated_at = now()
       WHERE slug = $1
       RETURNING id, slug, title, draft_schema, design_meta, live_release_id, revision,
                 created_by, updated_by, created_at, updated_at`,
      [
        slug,
        targetTitle,
        JSON.stringify(targetSchema),
        targetMeta !== null ? JSON.stringify(targetMeta) : null,
        actor,
      ],
    );
    return rows[0] ? mapPageRow(rows[0]) : null;
  }

  async deletePage(slug: string): Promise<boolean> {
    const count = await this.sql.execute(`DELETE FROM pages WHERE slug = $1`, [slug]);
    return count > 0;
  }

  async createReleaseSnapshot(input: {
    slug: string;
    schemaSnapshot: WirePageData;
    materialsLock: Record<string, MaterialLockEntry>;
    publishedBy: string;
  }): Promise<PageReleaseSnapshot> {
    const page = await this.getBySlug(input.slug);
    if (!page) throw new NotFoundException(`页面 "${input.slug}" 不存在`);

    const maxRows = await this.sql.query<{ max_no: number | null }>(
      `SELECT MAX(release_no) AS max_no FROM page_releases WHERE page_id = $1::uuid`,
      [page.id],
    );
    const nextNo = Number(maxRows[0]?.max_no ?? 0) + 1;

    const rows = await this.sql.query<PgReleaseRow>(
      `INSERT INTO page_releases (page_id, slug, release_no, schema_snapshot, materials_lock, published_by)
       VALUES ($1::uuid, $2, $3, $4::jsonb, $5::jsonb, $6)
       RETURNING id, page_id, slug, release_no, schema_snapshot, materials_lock, published_by, published_at`,
      [
        page.id,
        page.slug,
        nextNo,
        JSON.stringify(input.schemaSnapshot),
        JSON.stringify(input.materialsLock),
        input.publishedBy,
      ],
    );
    const snapshot = mapReleaseRow(rows[0]!);
    await this.sql.execute(
      `UPDATE pages SET live_release_id = $2::uuid, updated_by = $3, updated_at = now() WHERE id = $1::uuid`,
      [page.id, snapshot.id, input.publishedBy],
    );
    return snapshot;
  }

  async getLiveRelease(slug: string): Promise<PageReleaseSnapshot | null> {
    const rows = await this.sql.query<PgReleaseRow>(
      `SELECT r.id, r.page_id, r.slug, r.release_no, r.schema_snapshot, r.materials_lock, r.published_by, r.published_at
       FROM pages p
       JOIN page_releases r ON r.id = p.live_release_id
       WHERE p.slug = $1 LIMIT 1`,
      [slug],
    );
    return rows[0] ? mapReleaseRow(rows[0]) : null;
  }

  async listReleases(slug: string): Promise<PageReleaseSnapshot[]> {
    const rows = await this.sql.query<PgReleaseRow>(
      `SELECT id, page_id, slug, release_no, schema_snapshot, materials_lock, published_by, published_at
       FROM page_releases WHERE slug = $1 ORDER BY release_no DESC`,
      [slug],
    );
    return rows.map(mapReleaseRow);
  }
}
