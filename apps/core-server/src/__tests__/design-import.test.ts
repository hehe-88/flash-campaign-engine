import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFigmaFrame } from '@flash/schema-protocol';
import { DesignController, parseFrameLink } from '../design/design.controller.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
describe('Figma Frame adapter', () => {
  const prototype = 'https://www.figma.com/proto/demoFile/Untitled';
  it.each([
    [prototype + '?node-id=2-2&t=demo&scaling=min-zoom&page-id=0%3A1&starting-point-node-id=3%3A4', '2:2'],
    [prototype + '?page-id=0%3A1&starting-point-node-id=3%3A4', '3:4'],
    ['[预览](' + prototype + '?node-id=2-2\\&page-id=0%3A1)', '2:2'],
    ['https://figma.com/file/demoFile/Untitled?node-id=2%3A2', '2:2'],
    [
      'https://www.figma.com/proto/3hDXMk0rSicABcMClLdxe1/Untitled?node-id=2-2&t=VL1sDz4rHslEdl7W-1&scaling=min-zoom&content-scaling=fixed&page-id=0%3A1&starting-point-node-id=2%3A2',
      '2:2',
    ],
  ])('resolves the selected Figma node from %s', (url, id) => {
    expect(parseFrameLink(url).id).toBe(id);
  });
  it('resolves branch file keys from branch URLs', () => {
    expect(
      parseFrameLink('https://www.figma.com/design/baseFile/branch/branchKey/Title?node-id=4-5'),
    ).toEqual({ key: 'branchKey', id: '4:5' });
  });
  it('requires a frame or starting point for a prototype', () => {
    expect(() => parseFrameLink(prototype + '?page-id=0%3A1')).toThrow();
  });
  it('reads only the selected node and resolves its image layer', async () => {
    vi.stubEnv('FIGMA_ACCESS_TOKEN', 'test-only');
    const entry = {
      document: {
        id: '1:2',
        type: 'FRAME',
        children: [{ id: '1:3', type: 'VECTOR', absoluteBoundingBox: { width: 80, height: 40 } }],
      },
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ nodes: { '1:2': entry } }))
      .mockResolvedValueOnce(
        Response.json({
          images: { '1:2': 'https://example.com/frame.png', '1:3': 'https://example.com/figure.png' },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);
    const data = await new DesignController().figma({
      url: 'https://www.figma.com/design/abc/Example?node-id=1-2',
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://api.figma.com/v1/files/abc/nodes?ids=1%3A2');
    expect(data.layers[1]?.image?.ratio).toBe(2);
    expect(data.previewUrl).toBe('https://example.com/frame.png');
  });
  it('only accepts registered matches for the requested design regions', async () => {
    const frame = readFigmaFrame('test', {
      document: { id: '1:1', type: 'FRAME', children: [{ id: '1:2', type: 'FRAME', name: '展开栏' }] },
    });
    vi.stubEnv('LLM_API_KEY', 'mock');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  matches: [
                    { id: '1:2', type: 'DesignGap', props: {} },
                    { id: 'outside', type: 'Banner', props: {} },
                    { id: '1:2', type: 'Invented', props: {} },
                  ],
                }),
              },
            },
          ],
        }),
      ),
    );
    expect(await new DesignController().match(frame)).toEqual({
      '1:2': { type: 'DesignGap', props: {} },
    });
  });
  it('asks for a frame link and reports missing credentials', async () => {
    expect(() => parseFrameLink('https://example.com/design/abc?node-id=1-2')).toThrow();
    vi.stubEnv('FIGMA_ACCESS_TOKEN', '');
    await expect(
      new DesignController().figma({ url: 'https://www.figma.com/design/abc?node-id=1-2' }),
    ).rejects.toThrow('FIGMA_ACCESS_TOKEN');
  });
  it('surfaces missing file_content:read scope errors clearly and tolerates null image renders', async () => {
    vi.stubEnv('FIGMA_ACCESS_TOKEN', 'test-only');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        Response.json(
          {
            status: 403,
            err: 'Invalid scope(s): current_user:read. This endpoint requires the file_content:read scope',
          },
          { status: 403 },
        ),
      ),
    );
    await expect(
      new DesignController().figma({ url: prototype + '?node-id=2-2' }),
    ).rejects.toThrow('file_content:read');

    const entry = {
      document: {
        id: '2:2',
        type: 'FRAME',
        cornerRadius: 9999,
        itemSpacing: -4,
        fills: null,
        children: [
          { id: '2:3', type: 'VECTOR', absoluteBoundingBox: { width: 100, height: 50 } },
          {
            id: '2:4',
            type: 'INSTANCE',
            componentId: '9:9',
            componentProperties: {
              label: { value: '立即参与' },
              complex: { value: { nested: true } },
            },
          },
        ],
      },
    };
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(Response.json({ nodes: { '2:2': entry } }))
        .mockResolvedValueOnce(
          Response.json({
            images: { '2:2': 'https://example.com/frame.png', '2:3': null },
          }),
        ),
    );
    const controller = new DesignController();
    const frame = await controller.figma({ url: prototype + '?node-id=2-2' });
    expect(frame.layers[0]?.stack?.radius).toBe(4000);
    expect(frame.layers[0]?.stack?.gap).toBe(0);
    expect(frame.layers[1]?.image).toBeUndefined();
    expect(frame.layers[2]?.values).toEqual({ label: '立即参与' });
    // Second call for the same frame hits the short-lived cache instead of burning Figma quota.
    const cached = await controller.figma({ url: prototype + '?node-id=2-2' });
    expect(cached).toEqual(frame);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ status: 429, err: 'Rate limit exceeded' }), {
          status: 429,
          headers: {
            'Content-Type': 'application/json',
            'retry-after': '7200',
            'x-figma-plan-tier': 'starter',
          },
        }),
      ),
    );
    await expect(
      new DesignController().figma({ url: prototype + '?node-id=9-9' }),
    ).rejects.toThrow('HTTP 429');
  });
  it('analyzes design layers into non-overlapping semantic components via LLM and falls back when offline', async () => {
    const frame = readFigmaFrame('demo', {
      type: 'COMPONENT',
      id: '7:3',
      name: 'Explore stays',
      width: 402,
      height: 800,
      children: [
        {
          type: 'FRAME',
          id: '2:4',
          name: 'Screen content',
          x: 0,
          y: 0,
          width: 402,
          height: 600,
          children: [
            {
              type: 'FRAME',
              id: '2:113',
              name: 'Search stays',
              x: 24,
              y: 20,
              width: 354,
              height: 52,
              children: [{ type: 'TEXT', id: '2:117', characters: 'Where would you like to stay?' }],
            },
            {
              type: 'FRAME',
              id: '2:160',
              name: 'The Slow',
              x: 24,
              y: 100,
              width: 354,
              height: 72,
              children: [{ type: 'TEXT', id: '2:163', characters: 'The Slow' }],
            },
            {
              type: 'FRAME',
              id: '2:170',
              name: 'Como Uma Canggu',
              x: 24,
              y: 190,
              width: 354,
              height: 72,
              children: [{ type: 'TEXT', id: '2:173', characters: 'Como Uma Canggu' }],
            },
          ],
        },
        {
          type: 'FRAME',
          id: '2:5',
          name: 'Bottom navigation',
          x: 0,
          y: 712,
          width: 402,
          height: 88,
          children: [{ type: 'TEXT', id: '2:28', characters: 'Explore' }],
        },
      ],
    });

    // Offline heuristic fallback when LLM_API_KEY is empty.
    vi.stubEnv('LLM_API_KEY', '');
    const fallback = await new DesignController().analyze(frame);
    expect(fallback.source).toBe('heuristic');
    expect(fallback.components.length).toBeGreaterThanOrEqual(3);

    // Live LLM response with overlapping ancestor ("2:4") and child ("2:113") -> prefers child components.
    vi.stubEnv('LLM_API_KEY', 'mock');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        Response.json({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  summary: '识别出搜索栏、2 个可复用房源项与底部导航',
                  components: [
                    {
                      id: '2:4',
                      componentName: 'ScreenContent',
                      title: '整页容器（应被去重）',
                      category: 'layout',
                      status: 'static_layout',
                      reason: 'outer',
                    },
                    {
                      id: '2:113',
                      componentName: 'SearchBar',
                      title: '搜索筛选栏',
                      category: 'interactive',
                      status: 'new_component',
                      reason: '支持输入关键词与打开筛选',
                      interaction: '点击进入搜索页',
                      props: [{ key: 'placeholder', label: '提示文案', type: 'text', sample: 'Where would you like to stay?' }],
                    },
                    {
                      id: '2:160',
                      componentName: 'StayListItem',
                      title: '房源列表项',
                      category: 'business',
                      status: 'new_component',
                      reusableGroup: 'StayListItem',
                      reason: '同构房源卡片',
                      props: [{ key: 'name', label: '名称', type: 'text', sample: 'The Slow' }],
                    },
                    {
                      id: '2:170',
                      componentName: 'StayListItem',
                      title: '房源列表项',
                      category: 'business',
                      status: 'new_component',
                      reusableGroup: 'StayListItem',
                      reason: '同构房源卡片',
                      props: [{ key: 'name', label: '名称', type: 'text', sample: 'Como Uma Canggu' }],
                    },
                    {
                      id: '2:5',
                      componentName: 'BottomTabBar',
                      title: '底部导航栏',
                      category: 'navigation',
                      status: 'new_component',
                      reason: '四端主导航切换',
                    },
                  ],
                }),
              },
            },
          ],
        }),
      ),
    );
    const analyzed = await new DesignController().analyze(frame);
    expect(analyzed.source).toBe('agent');
    expect(analyzed.components.map((c) => c.id)).toEqual(['2:113', '2:160', '2:170', '2:5']);
    expect(analyzed.components[0]?.canvasNodeId).toBe('fig:demo:2%3A113');
    expect(analyzed.components.filter((c) => c.reusableGroup === 'StayListItem')).toHaveLength(2);
  });
});
