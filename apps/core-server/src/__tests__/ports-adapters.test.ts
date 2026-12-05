import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConflictException } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CodingVerificationReport, DesignContract } from '@flash/schema-protocol';
import {
  LocalMaterialRegistryRepository,
  LocalObjectStorageAdapter,
  LocalPageRepository,
  PostgresMaterialRegistryRepository,
  type ISqlExecutor,
} from '../ports/index.js';

const tempDirs: string[] = [];
function makeTmpDir() {
  const dir = mkdtempSync(join(tmpdir(), 'flash-ports-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

const SAMPLE_CONTRACT: DesignContract = {
  key: 'CouponBanner',
  version: 1,
  title: '满减领券横幅',
  purpose: '用于大促会场顶部满减领券提醒',
  matchKey: 'coupon-banner',
  fields: [{ key: 'title', label: '标题', type: 'text', sample: '满300减50' }],
};

const PASS_VERIFY: CodingVerificationReport = {
  astCheckPassed: true,
  typecheckPassed: true,
  ssrDualModePassed: true,
  propSensitivity: { boundCount: 1, total: 1, rate: 100, unbound: [] },
  interactionSmoke: { passed: true, detail: 'ok' },
};

describe('Hexagonal ports & adapters', () => {
  it('supports draft storage, publish promotion, conflict protection, and vector search in LocalMaterialRegistryRepository', async () => {
    const repo = new LocalMaterialRegistryRepository(makeTmpDir());

    const draft = await repo.createDraftVersion({
      componentKey: 'CouponBanner',
      draftTag: 'draft-abc123',
      manifest: SAMPLE_CONTRACT,
      sourceCode: 'export default {}',
      bundleUrl: 'https://cdn.example.com/materials/drafts/CouponBanner/draft-abc123.mjs',
      bundleIntegrity: 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=',
      verification: PASS_VERIFY,
      createdBy: 'ops-1',
    });
    expect(draft.type).toBe('design.CouponBanner@draft-abc123');

    const resolved = await repo.getVersionsByTypes([draft.type]);
    expect(resolved[draft.type]?.bundleUrl).toBe(draft.bundleUrl);

    const v1 = await repo.promoteToPublished({
      componentKey: 'CouponBanner',
      manifest: SAMPLE_CONTRACT,
      sourceCode: 'source-v1',
      bundleUrl: 'https://cdn.example.com/materials/published/CouponBanner/v1.mjs',
      bundleIntegrity: 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=',
      verification: PASS_VERIFY,
      editDiffRatio: 0.05,
      embedding: [1, 0, 0],
      publishedBy: 'dev-1',
    });
    expect(v1.version).toBe(1);
    expect(v1.type).toBe('design.CouponBanner@1');

    // Duplicate version with different source must raise 409 Conflict
    await expect(
      repo.promoteToPublished({
        componentKey: 'CouponBanner',
        expectedVersion: 1,
        manifest: SAMPLE_CONTRACT,
        sourceCode: 'source-v1-modified',
        bundleUrl: 'https://cdn.example.com/materials/published/CouponBanner/v1b.mjs',
        bundleIntegrity: 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=',
        verification: PASS_VERIFY,
        editDiffRatio: 0.2,
        publishedBy: 'dev-2',
      }),
    ).rejects.toThrow(ConflictException);

    const similar = await repo.searchSimilarPublished('满减 领券', 5, [0.99, 0.01, 0]);
    expect(similar[0]?.componentKey).toBe('CouponBanner');
  });

  it('executes pgvector cosine query and maps 23505 unique conflict in PostgresMaterialRegistryRepository', async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('embedding <=>')) {
        return [
          {
            id: '00000000-0000-0000-0000-000000000001',
            component_key: 'CouponBanner',
            version: 1,
            draft_tag: null,
            status: 'published',
            base_type: null,
            manifest_json: SAMPLE_CONTRACT,
            source_code: 'source-v1',
            bundle_url: 'https://cdn.example.com/v1.mjs',
            bundle_integrity: 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=',
            verification_json: PASS_VERIFY,
            edit_diff_ratio: 0,
            created_by: 'dev-1',
            published_by: 'dev-1',
            created_at: new Date().toISOString(),
            published_at: new Date().toISOString(),
          },
        ];
      }
      if (sql.includes('INSERT INTO material_versions')) {
        throw new Error('duplicate key value violates unique constraint "uq_material_published_ver" (23505)');
      }
      return [{ latest_version: 1 }];
    });
    const execute = vi.fn(async () => 1);
    const mockSql: ISqlExecutor = { query: query as ISqlExecutor['query'], execute };

    const pgRepo = new PostgresMaterialRegistryRepository(mockSql);
    const hits = await pgRepo.searchSimilarPublished('满减', 5, [0.1, 0.2, 0.3]);
    expect(hits).toHaveLength(1);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('embedding <=>'), ['[0.1,0.2,0.3]', 5]);

    await expect(
      pgRepo.promoteToPublished({
        componentKey: 'CouponBanner',
        expectedVersion: 1,
        manifest: SAMPLE_CONTRACT,
        sourceCode: 'source-v1',
        bundleUrl: 'https://cdn.example.com/v1.mjs',
        bundleIntegrity: 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=',
        verification: PASS_VERIFY,
        editDiffRatio: 0,
        publishedBy: 'dev-1',
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('enforces optimistic locking and immutable release snapshots in LocalPageRepository', async () => {
    const repo = new LocalPageRepository(makeTmpDir());
    const schema = {
      version: 1 as const,
      rootId: 'root',
      nodes: {
        root: { id: 'root', type: 'PageRoot', parentId: null, childrenIds: [], props: { title: '活动页' } },
      },
    };
    const created = await repo.createPage({
      slug: 'promo-1111',
      title: '双十一主会场',
      draftSchema: schema,
      actor: 'ops-1',
    });
    expect(created.revision).toBe(1);

    const updated = await repo.updatePageDraft(
      'promo-1111',
      { title: '双十一主会场 V2', expectedRevision: 1 },
      'ops-2',
    );
    expect(updated?.revision).toBe(2);

    // Stale revision must fail with 409 Conflict
    await expect(
      repo.updatePageDraft('promo-1111', { title: '覆盖尝试', expectedRevision: 1 }, 'ops-3'),
    ).rejects.toThrow(ConflictException);

    const rel = await repo.createReleaseSnapshot({
      slug: 'promo-1111',
      schemaSnapshot: schema,
      materialsLock: {
        'design.CouponBanner@1': {
          bundleUrl: 'https://cdn.example.com/v1.mjs',
          integrity: 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=',
          version: 1,
        },
      },
      publishedBy: 'ops-2',
    });
    expect(rel.releaseNo).toBe(1);
    const live = await repo.getLiveRelease('promo-1111');
    expect(live?.id).toBe(rel.id);
  });

  it('stores and serves objects safely in LocalObjectStorageAdapter', async () => {
    const store = new LocalObjectStorageAdapter(makeTmpDir());
    const uploaded = await store.putObject({
      key: 'materials/drafts/CouponBanner/draft-1.mjs',
      body: 'export const ok = true;',
      contentType: 'application/javascript; charset=utf-8',
    });
    expect(await store.headObject(uploaded.key)).toBe(true);
    const read = store.readLocalObject(uploaded.key);
    expect(read?.buffer.toString('utf8')).toBe('export const ok = true;');
    expect(() => store.readLocalObject('../../etc/passwd')).toThrow(/非法对象键路径/);
  });
});
