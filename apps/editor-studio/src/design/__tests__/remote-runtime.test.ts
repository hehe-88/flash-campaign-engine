import { describe, expect, it, vi } from 'vitest';
import {
  PreviewSandboxMessageSchema,
  type PageReleaseSnapshot,
  type RemoteMaterialMeta,
} from '@flash/schema-protocol';
import { publishPageSnapshot, resolveRemoteMaterialsFromApi } from '../remote-runtime.js';

describe('editor-studio remote runtime client', () => {
  it('resolves remote materials batch metadata from core-server', async () => {
    const meta: RemoteMaterialMeta = {
      type: 'design.PromoCard@1',
      componentKey: 'PromoCard',
      version: 1,
      status: 'published',
      manifest: {
        key: 'PromoCard',
        version: 1,
        title: '促销卡片',
        purpose: '展示大促商品',
        matchKey: 'promo-card',
        fields: [{ key: 'title', label: '标题', type: 'text', sample: '立减100' }],
      },
      bundleUrl: 'https://cdn.example.com/materials/published/PromoCard/v1.abc.mjs',
      bundleIntegrity: 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=',
    };

    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ materials: { [meta.type]: meta } }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    try {
      const resolved = await resolveRemoteMaterialsFromApi(
        [meta.type, 'Banner'],
        'https://api.example.com/api',
      );
      expect(resolved[meta.type]?.bundleUrl).toBe(meta.bundleUrl);
      expect(fetchMock).toHaveBeenCalledWith(
        'https://api.example.com/api/design/materials/resolve',
        expect.objectContaining({ method: 'POST' }),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('publishes immutable PageRelease snapshot and validates protocol', async () => {
    const snapshot: PageReleaseSnapshot = {
      id: 'rel-1',
      pageId: 'page-1',
      slug: 'promo-1111',
      releaseNo: 1,
      schemaSnapshot: {
        version: 1,
        rootId: 'root',
        nodes: {
          root: { id: 'root', type: 'PageRoot', parentId: null, childrenIds: [], props: { title: '大促' } },
        },
      },
      materialsLock: {},
      publishedBy: 'ops-1',
      publishedAt: new Date().toISOString(),
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: async () => snapshot })),
    );
    try {
      const res = await publishPageSnapshot('promo-1111', 'https://api.example.com/api');
      expect(res.releaseNo).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }

    const readyMsg = PreviewSandboxMessageSchema.parse({
      protocol: 'flash-preview/v1',
      kind: 'PREVIEW_READY',
    });
    expect(readyMsg.kind).toBe('PREVIEW_READY');
  });
});
