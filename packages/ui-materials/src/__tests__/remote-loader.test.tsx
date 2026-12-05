import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PageSchema, type RemoteMaterialMeta } from '@flash/schema-protocol';
import {
  PageRenderer,
  clearRemoteMaterialCache,
  ensureRemoteMaterialsLoaded,
} from '../index.js';

describe('RemoteMaterialLoader & PageRenderer isolation', () => {
  it('loads remote tagged draft via createRelease(React) and renders inside PageRenderer', async () => {
    clearRemoteMaterialCache();
    const meta: RemoteMaterialMeta = {
      type: 'design.RemoteCard@draft-9a8b7c',
      componentKey: 'RemoteCard',
      draftTag: 'draft-9a8b7c',
      version: null,
      status: 'draft',
      manifest: {
        key: 'RemoteCard',
        version: 1,
        title: '远程测试卡片',
        purpose: '测试远程加载与 Hooks',
        matchKey: 'remote-card',
        fields: [{ key: 'heading', label: '标题', type: 'text', sample: '默认标题' }],
      },
      bundleUrl: 'https://cdn.example.com/materials/drafts/RemoteCard/draft-9a8b7c.mjs',
      bundleIntegrity: 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=',
    };

    const resolver = vi.fn(async () => ({ [meta.type]: meta }));
    const importer = vi.fn(async () => ({
      createRelease(ReactLib: typeof React) {
        function RemoteCardComp(props: { heading: string }) {
          const [tag] = ReactLib.useState('HOOK_OK');
          return ReactLib.createElement('section', null, `${props.heading}-${tag}`);
        }
        return {
          manifest: meta.manifest,
          render: (vals: Record<string, unknown>) =>
            ReactLib.createElement(RemoteCardComp, {
              heading: String(vals.heading ?? '默认标题'),
            }),
        };
      },
    }));

    const result = await ensureRemoteMaterialsLoaded([meta.type], resolver, { importer });
    expect(result.failed).toEqual([]);
    expect(result.loaded).toEqual([meta.type]);

    const schema = PageSchema.parse({
      version: 1,
      rootId: 'root',
      nodes: {
        root: { id: 'root', type: 'PageRoot', parentId: null, childrenIds: ['n1'], props: { title: '页' } },
        n1: {
          id: 'n1',
          type: meta.type,
          parentId: 'root',
          childrenIds: [],
          props: { heading: '线上远程渲染' },
        },
      },
    });
    const html = renderToStaticMarkup(React.createElement(PageRenderer, { schema, mode: 'canvas' }));
    expect(html).toContain('线上远程渲染-HOOK_OK');
  });

  it('reports missing remote material gracefully without throwing', async () => {
    clearRemoteMaterialCache();
    const res = await ensureRemoteMaterialsLoaded(
      ['design.NonExistent@99'],
      async () => ({}),
    );
    expect(res.loaded).toEqual([]);
    expect(res.failed).toHaveLength(1);
    expect(res.failed[0]?.type).toBe('design.NonExistent@99');
  });
});
