import { type ComponentNode, type PageData, materialRegistry } from '@flash/schema-protocol';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  PageRenderer,
  getRegisteredMaterialRendererTypes,
  registerMaterialRenderer,
} from '../index.js';

describe('@flash/ui-materials Automated Material Compliance & SSR Gate', () => {
  it('Gate 1: every registered MaterialManifest (except PageRoot) has a paired isomorphic React renderer', () => {
    const registeredRenderers = new Set(getRegisteredMaterialRendererTypes());
    for (const manifest of materialRegistry.getAll()) {
      if (manifest.type === 'PageRoot') continue;
      expect(
        registeredRenderers.has(manifest.type),
        `Material "${manifest.type}" is missing a registered React renderer in @flash/ui-materials`,
      ).toBe(true);
    }
  });

  it('Gate 2: defaultProps and every previewVariant mockProps strictly pass the material own Zod propsSchema', () => {
    for (const manifest of materialRegistry.getAll()) {
      const defaults = manifest.defaultProps();
      const defaultParsed = manifest.propsSchema.safeParse(defaults);
      expect(
        defaultParsed.success,
        `Material "${manifest.type}" defaultProps failed Zod validation`,
      ).toBe(true);

      for (const variant of manifest.previewVariants ?? []) {
        const mergedProps = { ...defaults, ...(variant.mockProps ?? {}) };
        const variantParsed = manifest.propsSchema.safeParse(mergedProps);
        expect(
          variantParsed.success,
          `Material "${manifest.type}" previewVariant "${variant.id}" failed Zod validation`,
        ).toBe(true);
      }
    }
  });

  it('Gate 3: every registered material & previewVariant renders safely in pure Node SSR (no window/document)', () => {
    expect(typeof (globalThis as { window?: unknown }).window).toBe('undefined');

    for (const manifest of materialRegistry.getAll()) {
      if (manifest.type === 'PageRoot') continue;

      const nodeId = `test_${manifest.type.toLowerCase()}`;
      const testNode: ComponentNode = {
        id: nodeId,
        type: manifest.type,
        parentId: 'root',
        childrenIds: [],
        props: manifest.defaultProps() as Record<string, unknown>,
      };

      const page: PageData = {
        version: 1,
        rootId: 'root',
        nodes: {
          root: {
            id: 'root',
            type: 'PageRoot',
            parentId: null,
            childrenIds: [nodeId],
            props: { title: 'Compliance Gate', backgroundColor: '#f8fafc' },
          },
          [nodeId]: testNode,
        },
      };

      const liveHtml = renderToString(
        <PageRenderer schema={page} serverNow={1_700_000_000_000} mode="live" />,
      );
      expect(liveHtml).toContain(`data-node-id="${nodeId}"`);

      for (const variant of manifest.previewVariants ?? []) {
        const variantHtml = renderToString(
          <PageRenderer
            schema={page}
            serverNow={1_700_000_000_000}
            mode="canvas"
            selectedNodeId={nodeId}
            previewVariants={{ [nodeId]: variant.id }}
          />,
        );
        expect(variantHtml).toContain(`data-node-id="${nodeId}"`);
      }
    }
  });

  it('Gate 4: isolates faulty material plugin runtime errors without crashing sibling nodes', () => {
    registerMaterialRenderer('FaultyTestMaterial', () => {
      throw new Error('Simulated plugin render error');
    });

    const page: PageData = {
      version: 1,
      rootId: 'root',
      nodes: {
        root: {
          id: 'root',
          type: 'PageRoot',
          parentId: null,
          childrenIds: ['safe_banner'],
          props: { title: '容错测试', backgroundColor: '#ffffff' },
        },
        safe_banner: {
          id: 'safe_banner',
          type: 'Banner',
          parentId: 'root',
          childrenIds: [],
          props: { imageUrl: 'https://cdn.example.com/ok.webp', aspectRatio: 2 },
        },
      },
    };

    const html = renderToString(<PageRenderer schema={page} serverNow={1_700_000_000_000} />);
    expect(html).toContain('data-node-id="safe_banner"');
  });
});
