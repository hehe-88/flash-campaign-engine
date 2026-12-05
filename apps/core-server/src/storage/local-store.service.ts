import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Injectable } from '@nestjs/common';

export interface LocalPageRecord {
  id: string;
  slug: string;
  title: string;
  draftSchema: unknown;
  designMeta: unknown | null;
  createdAt: string;
  updatedAt: string;
}

export interface LocalEvalRunRecord {
  id: string;
  suite: string;
  model: string;
  overallPass: boolean;
  passRate: number;
  totalMs: number;
  stages: unknown[];
  diagnosis: string | null;
  createdAt: string;
}

const __dirname = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(__dirname, '../../../..');

@Injectable()
export class LocalStoreService {
  private readonly dataDir: string;
  private readonly pagesFile: string;
  private readonly evalRunsFile: string;

  constructor(dataDir?: string) {
    this.dataDir = dataDir ?? process.env.LOCAL_DATA_DIR ?? join(REPO_ROOT, 'storage/data');
    this.pagesFile = join(this.dataDir, 'pages.json');
    this.evalRunsFile = join(this.dataDir, 'eval-runs.json');
  }

  private ensureDir() {
    mkdirSync(this.dataDir, { recursive: true });
  }

  private readJson<T>(filePath: string, fallback: T): T {
    if (!existsSync(filePath)) return fallback;
    try {
      return JSON.parse(readFileSync(filePath, 'utf8')) as T;
    } catch {
      return fallback;
    }
  }

  private writeJson(filePath: string, data: unknown) {
    this.ensureDir();
    const tmp = `${filePath}.${randomUUID().slice(0, 8)}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    renameSync(tmp, filePath);
  }

  // ---- Design Pages / Sessions ----

  listPages(): LocalPageRecord[] {
    const pages = this.readJson<LocalPageRecord[]>(this.pagesFile, []);
    return pages.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getPageBySlug(slug: string): LocalPageRecord | null {
    return this.listPages().find((p) => p.slug === slug) ?? null;
  }

  createPage(input: {
    slug: string;
    title: string;
    draftSchema: unknown;
    designMeta?: unknown;
  }): LocalPageRecord {
    const pages = this.listPages();
    const now = new Date().toISOString();
    const record: LocalPageRecord = {
      id: randomUUID(),
      slug: input.slug,
      title: input.title,
      draftSchema: input.draftSchema,
      designMeta: input.designMeta ?? null,
      createdAt: now,
      updatedAt: now,
    };
    pages.unshift(record);
    this.writeJson(this.pagesFile, pages);
    return record;
  }

  updatePage(
    slug: string,
    patch: { title?: string; draftSchema?: unknown; designMeta?: unknown },
  ): LocalPageRecord | null {
    const pages = this.listPages();
    const idx = pages.findIndex((p) => p.slug === slug);
    if (idx < 0) return null;
    const prev = pages[idx]!;
    const updated: LocalPageRecord = {
      ...prev,
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.draftSchema !== undefined ? { draftSchema: patch.draftSchema } : {}),
      ...(patch.designMeta !== undefined ? { designMeta: patch.designMeta } : {}),
      updatedAt: new Date().toISOString(),
    };
    pages[idx] = updated;
    this.writeJson(this.pagesFile, pages);
    return updated;
  }

  deletePage(slug: string): boolean {
    const pages = this.listPages();
    const filtered = pages.filter((p) => p.slug !== slug);
    if (filtered.length === pages.length) return false;
    this.writeJson(this.pagesFile, filtered);
    return true;
  }

  // ---- Eval Runs ----

  listEvalRuns(suite?: string, limit = 20): LocalEvalRunRecord[] {
    const all = this.readJson<LocalEvalRunRecord[]>(this.evalRunsFile, []);
    const filtered = suite ? all.filter((r) => r.suite === suite) : all;
    return filtered
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, Math.max(1, Math.min(100, limit)));
  }

  createEvalRun(
    input: Omit<LocalEvalRunRecord, 'id' | 'createdAt'>,
  ): LocalEvalRunRecord {
    const all = this.readJson<LocalEvalRunRecord[]>(this.evalRunsFile, []);
    const record: LocalEvalRunRecord = {
      id: randomUUID(),
      ...input,
      createdAt: new Date().toISOString(),
    };
    all.unshift(record);
    // Keep last 200 runs locally
    this.writeJson(this.evalRunsFile, all.slice(0, 200));
    return record;
  }
}
