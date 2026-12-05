import { describe, expect, it } from 'vitest';
import {
  PreviewSandboxMessageSchema,
  RemoteMaterialMetaSchema,
  auditPageForRelease,
  collectDesignMaterialTypes,
  designTaggedDraftType,
  parseDesignMaterialType,
} from '../index.js';

describe('online-runtime contracts', () => {
  it('parses published, dev, and tagged draft design material types', () => {
    expect(parseDesignMaterialType('design.SearchFilterBar@2')).toEqual({
      kind: 'published',
      key: 'SearchFilterBar',
      version: 2,
    });
    expect(parseDesignMaterialType('design.SearchFilterBar@dev')).toEqual({
      kind: 'draft',
      key: 'SearchFilterBar',
      draftTag: 'dev',
    });
    const tagged = designTaggedDraftType('SearchFilterBar', 'draft-8f3a1c');
    expect(parseDesignMaterialType(tagged)).toEqual({
      kind: 'draft',
      key: 'SearchFilterBar',
      draftTag: 'draft-8f3a1c',
    });
    expect(parseDesignMaterialType('Banner')).toBeNull();
  });

  it('validates remote material metadata and preview postMessage protocol', () => {
    const meta = RemoteMaterialMetaSchema.parse({
      type: 'design.SearchFilterBar@draft-a1b2c3',
      componentKey: 'SearchFilterBar',
      draftTag: 'draft-a1b2c3',
      version: null,
      status: 'draft',
      manifest: {
        key: 'SearchFilterBar',
        version: 1,
        title: '搜索筛选条',
        purpose: '支持关键词筛选',
        matchKey: 'search-filter',
        fields: [{ key: 'placeholder', label: '占位文案', type: 'text', sample: '搜索商品' }],
      },
      bundleUrl: 'https://cdn.example.com/materials/drafts/SearchFilterBar/draft-a1b2c3.mjs',
      bundleIntegrity: 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=',
    });

    const msg = PreviewSandboxMessageSchema.parse({
      protocol: 'flash-preview/v1',
      kind: 'SYNC_PAGE_STATE',
      mode: 'canvas',
      selectedNodeId: 'n1',
      pageSchema: {
        version: 1,
        rootId: 'root',
        nodes: {
          root: { id: 'root', type: 'PageRoot', parentId: null, childrenIds: ['n1'], props: { title: '测试页' } },
          n1: {
            id: 'n1',
            type: meta.type,
            parentId: 'root',
            childrenIds: [],
            props: { placeholder: '搜索商品' },
          },
        },
      },
      remoteMaterials: { [meta.type]: meta },
    });

    expect(msg.kind).toBe('SYNC_PAGE_STATE');
    if (msg.kind === 'SYNC_PAGE_STATE') {
      expect(collectDesignMaterialTypes(msg.pageSchema)).toEqual([meta.type]);
    }
  });

  it('blocks release when page contains draft material or DesignGap', () => {
    const blocked = auditPageForRelease({
      version: 1,
      rootId: 'root',
      nodes: {
        root: { id: 'root', type: 'PageRoot', parentId: null, childrenIds: ['g1', 'd1'], props: { title: '页' } },
        g1: { id: 'g1', type: 'DesignGap', parentId: 'root', childrenIds: [], props: {} },
        d1: {
          id: 'd1',
          type: 'design.SearchFilterBar@draft-a1b2c3',
          parentId: 'root',
          childrenIds: [],
          props: {},
        },
      },
    });
    expect(blocked.canRelease).toBe(false);
    expect(blocked.blockingReasons).toHaveLength(2);

    const ready = auditPageForRelease({
      version: 1,
      rootId: 'root',
      nodes: {
        root: { id: 'root', type: 'PageRoot', parentId: null, childrenIds: ['p1'], props: { title: '页' } },
        p1: {
          id: 'p1',
          type: 'design.SearchFilterBar@1',
          parentId: 'root',
          childrenIds: [],
          props: {},
        },
      },
    });
    expect(ready.canRelease).toBe(true);
    expect(ready.publishedDesignTypes).toEqual(['design.SearchFilterBar@1']);
  });
});
