import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ConflictException } from '@nestjs/common';
import {
  designTaggedDraftType,
  designType,
  parseDesignMaterialType,
  type MaterialVersionStatus,
  type RemoteMaterialMeta,
} from '@flash/schema-protocol';
import { REPO_ROOT } from '../storage/local-store.service.js';
import type {
  CreateDraftVersionInput,
  IMaterialRegistryRepository,
  PromoteDraftInput,
  StoredMaterialVersion,
} from './interfaces.js';
import type { ISqlExecutor } from './sql-client.js';

function toRemoteMeta(v: StoredMaterialVersion): RemoteMaterialMeta {
  return {
    id: v.id,
    type: v.type,
    componentKey: v.componentKey,
    version: v.version,
    draftTag: v.draftTag,
    status: v.status,
    manifest: v.manifest,
    bundleUrl: v.bundleUrl,
    bundleIntegrity: v.bundleIntegrity,
    createdBy: v.createdBy,
    publishedAt: v.publishedAt ?? null,
  };
}

function lexicalScore(queryText: string, v: StoredMaterialVersion): number {
  const hay = [
    v.componentKey,
    v.manifest.title,
    v.manifest.purpose,
    ...v.manifest.fields.map((f) => `${f.key} ${f.label} ${f.helpText ?? ''}`),
  ]
    .join(' ')
    .toLowerCase();
  const tokens = queryText
    .toLowerCase()
    .split(/[\s,，。;；/|_()-]+/)
    .filter((t) => t.length >= 2);
  if (tokens.length === 0) return 0;
  let score = 0;
  for (const tok of tokens) {
    if (hay.includes(tok)) score += 1;
  }
  return score / tokens.length;
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom === 0 ? 0 : dot / denom;
}

/**
 * 本地文件版物料注册中心（供 STORAGE_MODE=local 单机联调与单测使用）
 */
export class LocalMaterialRegistryRepository implements IMaterialRegistryRepository {
  private readonly filePath: string;

  constructor(dataDir?: string) {
    const dir = dataDir ?? process.env.LOCAL_DATA_DIR ?? join(REPO_ROOT, 'storage/data');
    this.filePath = join(dir, 'material-registry.json');
  }

  private readAll(): StoredMaterialVersion[] {
    if (!existsSync(this.filePath)) return [];
    try {
      return JSON.parse(readFileSync(this.filePath, 'utf8')) as StoredMaterialVersion[];
    } catch {
      return [];
    }
  }

  private writeAll(records: StoredMaterialVersion[]): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${randomUUID().slice(0, 8)}.tmp`;
    writeFileSync(tmp, JSON.stringify(records, null, 2), 'utf8');
    renameSync(tmp, this.filePath);
  }

  async listVersions(query?: {
    status?: MaterialVersionStatus;
    componentKey?: string;
    limit?: number;
  }): Promise<StoredMaterialVersion[]> {
    let items = this.readAll();
    if (query?.status) items = items.filter((i) => i.status === query.status);
    if (query?.componentKey) items = items.filter((i) => i.componentKey === query.componentKey);
    items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return query?.limit ? items.slice(0, query.limit) : items;
  }

  async searchSimilarPublished(
    queryText: string,
    topK: number,
    queryEmbedding?: number[],
  ): Promise<StoredMaterialVersion[]> {
    const published = await this.listVersions({ status: 'published' });
    return published
      .map((item) => {
        const vecScore =
          queryEmbedding && item.embedding ? cosineSimilarity(queryEmbedding, item.embedding) : 0;
        const lexScore = lexicalScore(queryText, item);
        return { item, score: queryEmbedding && item.embedding ? vecScore * 0.75 + lexScore * 0.25 : lexScore };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, topK)
      .map((x) => x.item);
  }

  async getVersionById(id: string): Promise<StoredMaterialVersion | null> {
    return this.readAll().find((i) => i.id === id) ?? null;
  }

  async getVersionByType(materialType: string): Promise<StoredMaterialVersion | null> {
    const all = this.readAll();
    const direct = all.find((i) => i.type === materialType);
    if (direct) return direct;
    const parsed = parseDesignMaterialType(materialType);
    if (!parsed) return null;
    if (parsed.kind === 'published') {
      return (
        all.find(
          (i) =>
            i.status === 'published' &&
            i.componentKey === parsed.key &&
            i.version === parsed.version,
        ) ?? null
      );
    }
    return (
      all.find(
        (i) =>
          i.status === 'draft' &&
          i.componentKey === parsed.key &&
          (i.draftTag === parsed.draftTag || parsed.draftTag === 'dev'),
      ) ?? null
    );
  }

  async getVersionsByTypes(materialTypes: string[]): Promise<Record<string, RemoteMaterialMeta>> {
    const result: Record<string, RemoteMaterialMeta> = {};
    for (const t of [...new Set(materialTypes)]) {
      const rec = await this.getVersionByType(t);
      if (rec) {
        result[t] = { ...toRemoteMeta(rec), type: t };
      }
    }
    return result;
  }

  async getLatestPublishedVersionNumber(componentKey: string): Promise<number> {
    const versions = this.readAll()
      .filter((i) => i.status === 'published' && i.componentKey === componentKey && i.version !== null)
      .map((i) => i.version as number);
    return versions.length ? Math.max(...versions) : 0;
  }

  async createDraftVersion(input: CreateDraftVersionInput): Promise<StoredMaterialVersion> {
    const all = this.readAll();
    const type = designTaggedDraftType(input.componentKey, input.draftTag);
    const now = new Date().toISOString();
    const record: StoredMaterialVersion = {
      id: randomUUID(),
      type,
      componentKey: input.componentKey,
      version: null,
      draftTag: input.draftTag,
      status: 'draft',
      baseType: input.baseType ?? null,
      manifest: input.manifest,
      sourceCode: input.sourceCode,
      bundleUrl: input.bundleUrl,
      bundleIntegrity: input.bundleIntegrity,
      verification: input.verification,
      editDiffRatio: 0,
      embedding: input.embedding ?? null,
      createdBy: input.createdBy,
      publishedBy: null,
      createdAt: now,
      publishedAt: null,
    };
    const filtered = all.filter(
      (i) => !(i.componentKey === input.componentKey && i.draftTag === input.draftTag),
    );
    filtered.unshift(record);
    this.writeAll(filtered);
    return record;
  }

  async promoteToPublished(input: PromoteDraftInput): Promise<StoredMaterialVersion> {
    const all = this.readAll();
    const latest = await this.getLatestPublishedVersionNumber(input.componentKey);
    const targetVersion = input.expectedVersion ?? Math.max(latest + 1, input.manifest.version);
    const conflict = all.find(
      (i) =>
        i.status === 'published' &&
        i.componentKey === input.componentKey &&
        i.version === targetVersion,
    );
    if (conflict) {
      if (conflict.sourceCode === input.sourceCode) return conflict;
      throw new ConflictException(
        `组件 ${input.componentKey}@${targetVersion} 已存在且源码不一致，请提升版本号后重试`,
      );
    }

    const nextManifest = { ...input.manifest, version: targetVersion };
    const now = new Date().toISOString();
    const record: StoredMaterialVersion = {
      id: randomUUID(),
      type: designType(nextManifest),
      componentKey: input.componentKey,
      version: targetVersion,
      draftTag: null,
      status: 'published',
      manifest: nextManifest,
      sourceCode: input.sourceCode,
      bundleUrl: input.bundleUrl,
      bundleIntegrity: input.bundleIntegrity,
      verification: input.verification,
      editDiffRatio: input.editDiffRatio,
      embedding: input.embedding ?? null,
      createdBy: input.publishedBy,
      publishedBy: input.publishedBy,
      createdAt: now,
      publishedAt: now,
    };
    all.unshift(record);
    this.writeAll(all);
    return record;
  }
}

interface PgMaterialVersionRow {
  id: string;
  component_key: string;
  version: number | null;
  draft_tag: string | null;
  status: MaterialVersionStatus;
  base_type: string | null;
  manifest_json: StoredMaterialVersion['manifest'];
  source_code: string;
  bundle_url: string;
  bundle_integrity: string;
  verification_json: StoredMaterialVersion['verification'];
  edit_diff_ratio: number;
  created_by: string;
  published_by: string | null;
  created_at: Date | string;
  published_at: Date | string | null;
}

function mapPgRow(row: PgMaterialVersionRow): StoredMaterialVersion {
  const type =
    row.status === 'published' && row.version !== null
      ? `design.${row.component_key}@${row.version}`
      : designTaggedDraftType(row.component_key, row.draft_tag ?? 'dev');
  return {
    id: row.id,
    type,
    componentKey: row.component_key,
    version: row.version,
    draftTag: row.draft_tag,
    status: row.status,
    baseType: row.base_type,
    manifest: row.manifest_json,
    sourceCode: row.source_code,
    bundleUrl: row.bundle_url,
    bundleIntegrity: row.bundle_integrity,
    verification: row.verification_json,
    editDiffRatio: Number(row.edit_diff_ratio ?? 0),
    createdBy: row.created_by,
    publishedBy: row.published_by,
    createdAt: new Date(row.created_at).toISOString(),
    publishedAt: row.published_at ? new Date(row.published_at).toISOString() : null,
  };
}

/**
 * 生产 PostgreSQL + pgvector 物料注册中心实现
 */
export class PostgresMaterialRegistryRepository implements IMaterialRegistryRepository {
  constructor(private readonly sql: ISqlExecutor) {}

  async listVersions(query?: {
    status?: MaterialVersionStatus;
    componentKey?: string;
    limit?: number;
  }): Promise<StoredMaterialVersion[]> {
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (query?.status) {
      params.push(query.status);
      conditions.push(`status = $${params.length}`);
    }
    if (query?.componentKey) {
      params.push(query.componentKey);
      conditions.push(`component_key = $${params.length}`);
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const limitClause = query?.limit ? `LIMIT ${Math.max(1, Math.min(500, query.limit))}` : '';
    const rows = await this.sql.query<PgMaterialVersionRow>(
      `SELECT id, component_key, version, draft_tag, status, base_type, manifest_json,
              source_code, bundle_url, bundle_integrity, verification_json,
              edit_diff_ratio, created_by, published_by, created_at, published_at
       FROM material_versions ${where}
       ORDER BY created_at DESC ${limitClause}`,
      params,
    );
    return rows.map(mapPgRow);
  }

  async searchSimilarPublished(
    queryText: string,
    topK: number,
    queryEmbedding?: number[],
  ): Promise<StoredMaterialVersion[]> {
    const safeTopK = Math.max(1, Math.min(50, topK));
    if (queryEmbedding && queryEmbedding.length > 0) {
      const vecLiteral = `[${queryEmbedding.join(',')}]`;
      const rows = await this.sql.query<PgMaterialVersionRow>(
        `SELECT id, component_key, version, draft_tag, status, base_type, manifest_json,
                source_code, bundle_url, bundle_integrity, verification_json,
                edit_diff_ratio, created_by, published_by, created_at, published_at
         FROM material_versions
         WHERE status = 'published' AND embedding IS NOT NULL
         ORDER BY embedding <=> $1::vector
         LIMIT $2`,
        [vecLiteral, safeTopK],
      );
      if (rows.length > 0) return rows.map(mapPgRow);
    }
    const published = await this.listVersions({ status: 'published', limit: 200 });
    return published
      .map((item) => ({ item, score: lexicalScore(queryText, item) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, safeTopK)
      .map((x) => x.item);
  }

  async getVersionById(id: string): Promise<StoredMaterialVersion | null> {
    const rows = await this.sql.query<PgMaterialVersionRow>(
      `SELECT id, component_key, version, draft_tag, status, base_type, manifest_json,
              source_code, bundle_url, bundle_integrity, verification_json,
              edit_diff_ratio, created_by, published_by, created_at, published_at
       FROM material_versions WHERE id = $1::uuid LIMIT 1`,
      [id],
    );
    return rows[0] ? mapPgRow(rows[0]) : null;
  }

  async getVersionByType(materialType: string): Promise<StoredMaterialVersion | null> {
    const parsed = parseDesignMaterialType(materialType);
    if (!parsed) return null;
    if (parsed.kind === 'published') {
      const rows = await this.sql.query<PgMaterialVersionRow>(
        `SELECT id, component_key, version, draft_tag, status, base_type, manifest_json,
                source_code, bundle_url, bundle_integrity, verification_json,
                edit_diff_ratio, created_by, published_by, created_at, published_at
         FROM material_versions
         WHERE status = 'published' AND component_key = $1 AND version = $2
         LIMIT 1`,
        [parsed.key, parsed.version],
      );
      return rows[0] ? mapPgRow(rows[0]) : null;
    }
    const rows = await this.sql.query<PgMaterialVersionRow>(
      `SELECT id, component_key, version, draft_tag, status, base_type, manifest_json,
              source_code, bundle_url, bundle_integrity, verification_json,
              edit_diff_ratio, created_by, published_by, created_at, published_at
       FROM material_versions
       WHERE status = 'draft' AND component_key = $1
         AND ($2 = 'dev' OR draft_tag = $2)
       ORDER BY created_at DESC LIMIT 1`,
      [parsed.key, parsed.draftTag],
    );
    return rows[0] ? mapPgRow(rows[0]) : null;
  }

  async getVersionsByTypes(materialTypes: string[]): Promise<Record<string, RemoteMaterialMeta>> {
    const result: Record<string, RemoteMaterialMeta> = {};
    for (const t of [...new Set(materialTypes)]) {
      const rec = await this.getVersionByType(t);
      if (rec) {
        result[t] = { ...toRemoteMeta(rec), type: t };
      }
    }
    return result;
  }

  async getLatestPublishedVersionNumber(componentKey: string): Promise<number> {
    const rows = await this.sql.query<{ latest_version: number }>(
      `SELECT latest_version FROM materials WHERE component_key = $1 LIMIT 1`,
      [componentKey],
    );
    return rows[0]?.latest_version ?? 0;
  }

  async createDraftVersion(input: CreateDraftVersionInput): Promise<StoredMaterialVersion> {
    await this.sql.execute(
      `INSERT INTO materials (component_key, title, created_by)
       VALUES ($1, $2, $3)
       ON CONFLICT (component_key) DO UPDATE SET title = EXCLUDED.title, updated_at = now()`,
      [input.componentKey, input.manifest.title, input.createdBy],
    );

    const vecLiteral = input.embedding?.length ? `[${input.embedding.join(',')}]` : null;
    const rows = await this.sql.query<PgMaterialVersionRow>(
      `INSERT INTO material_versions (
         component_key, version, draft_tag, status, base_type,
         manifest_json, source_code, bundle_url, bundle_integrity,
         verification_json, edit_diff_ratio, embedding, created_by
       )
       VALUES ($1, NULL, $2, 'draft', $3, $4::jsonb, $5, $6, $7, $8::jsonb, 0, $9::vector, $10)
       ON CONFLICT (component_key, draft_tag) DO UPDATE SET
         manifest_json = EXCLUDED.manifest_json,
         source_code = EXCLUDED.source_code,
         bundle_url = EXCLUDED.bundle_url,
         bundle_integrity = EXCLUDED.bundle_integrity,
         verification_json = EXCLUDED.verification_json
       RETURNING id, component_key, version, draft_tag, status, base_type, manifest_json,
                 source_code, bundle_url, bundle_integrity, verification_json,
                 edit_diff_ratio, created_by, published_by, created_at, published_at`,
      [
        input.componentKey,
        input.draftTag,
        input.baseType ?? null,
        JSON.stringify(input.manifest),
        input.sourceCode,
        input.bundleUrl,
        input.bundleIntegrity,
        JSON.stringify(input.verification),
        vecLiteral,
        input.createdBy,
      ],
    );
    return mapPgRow(rows[0]!);
  }

  async promoteToPublished(input: PromoteDraftInput): Promise<StoredMaterialVersion> {
    await this.sql.execute(
      `INSERT INTO materials (component_key, title, latest_version, created_by)
       VALUES ($1, $2, 0, $3)
       ON CONFLICT (component_key) DO NOTHING`,
      [input.componentKey, input.manifest.title, input.publishedBy],
    );

    const latest = await this.getLatestPublishedVersionNumber(input.componentKey);
    const targetVersion = input.expectedVersion ?? Math.max(latest + 1, input.manifest.version);
    const nextManifest = { ...input.manifest, version: targetVersion };
    const vecLiteral = input.embedding?.length ? `[${input.embedding.join(',')}]` : null;

    try {
      const rows = await this.sql.query<PgMaterialVersionRow>(
        `INSERT INTO material_versions (
           component_key, version, draft_tag, status,
           manifest_json, source_code, bundle_url, bundle_integrity,
           verification_json, edit_diff_ratio, embedding,
           created_by, published_by, published_at
         )
         VALUES ($1, $2, NULL, 'published', $3::jsonb, $4, $5, $6, $7::jsonb, $8, $9::vector, $10, $10, now())
         RETURNING id, component_key, version, draft_tag, status, base_type, manifest_json,
                   source_code, bundle_url, bundle_integrity, verification_json,
                   edit_diff_ratio, created_by, published_by, created_at, published_at`,
        [
          input.componentKey,
          targetVersion,
          JSON.stringify(nextManifest),
          input.sourceCode,
          input.bundleUrl,
          input.bundleIntegrity,
          JSON.stringify(input.verification),
          input.editDiffRatio,
          vecLiteral,
          input.publishedBy,
        ],
      );

      await this.sql.execute(
        `UPDATE materials SET latest_version = GREATEST(latest_version, $2), title = $3, updated_at = now()
         WHERE component_key = $1`,
        [input.componentKey, targetVersion, nextManifest.title],
      );
      return mapPgRow(rows[0]!);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('uq_material_published_ver') || msg.includes('23505')) {
        throw new ConflictException(
          `并发发布冲突：组件 ${input.componentKey}@${targetVersion} 已存在，请提升版本号后重试`,
        );
      }
      throw err;
    }
  }
}
