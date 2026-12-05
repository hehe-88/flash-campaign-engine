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

  it('passes catalog propsFields & prdContext to Agent 1 and enforces modification guardrails', async () => {
    const frame = readFigmaFrame('promo', {
      type: 'FRAME',
      id: '1:1',
      name: 'Campaign Page',
      width: 375,
      height: 600,
      children: [
        {
          type: 'FRAME',
          id: '1:10',
          name: 'Countdown Bar',
          x: 0,
          y: 0,
          width: 375,
          height: 60,
          children: [
            { type: 'TEXT', id: '1:11', characters: '距秒杀结束' },
            { type: 'TEXT', id: '1:12', characters: '02:15:30' },
            { type: 'TEXT', id: '1:13', characters: '限时特惠' },
          ],
        },
        {
          type: 'FRAME',
          id: '1:20',
          name: 'Hero Banner',
          x: 0,
          y: 70,
          width: 375,
          height: 180,
          children: [{ type: 'TEXT', id: '1:21', characters: '夏日大促' }],
        },
      ],
    });

    vi.stubEnv('LLM_API_KEY', 'mock');
    const fetchMock = vi.fn().mockResolvedValueOnce(
      Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                summary: '倒计时需新增角标，头图可直接复用',
                components: [
                  {
                    id: '1:10',
                    componentName: 'PromoCountdown',
                    title: '带角标倒计时',
                    category: 'interactive',
                    status: 'modify_existing',
                    matchedMaterialType: 'Countdown',
                    reason: '老组件缺少角标文案',
                    modifications: [
                      {
                        id: 'm1',
                        kind: 'add_prop',
                        targetProp: 'badgeText',
                        label: '角标文案',
                        propType: 'text',
                        sample: '限时特惠',
                        description: '新增可选角标 badgeText',
                        breaking: false,
                      },
                      {
                        id: 'm_dup',
                        kind: 'add_prop',
                        targetProp: 'prefixText', // Countdown 已有该字段，应被护栏剔除
                        label: '前缀文案',
                        propType: 'text',
                        sample: '距秒杀结束',
                        description: '重复添加已有字段',
                        breaking: false,
                      },
                      {
                        id: 'm_hallucinated',
                        kind: 'add_prop',
                        targetProp: 'ghostTag',
                        label: '幻觉标签',
                        propType: 'text',
                        sample: '原稿里完全不存在的文案XYZ', // 应被 grounded 护栏剔除
                        description: '幻觉新增字段',
                        breaking: false,
                      },
                    ],
                    props: [
                      {
                        key: 'badgeText',
                        label: '角标文案',
                        helpText: '展示在倒计时右侧的促销标签',
                        type: 'text',
                        sample: '限时特惠',
                      },
                    ],
                  },
                  {
                    id: '1:20',
                    componentName: 'HeroBanner',
                    title: '活动头图',
                    category: 'business',
                    status: 'modify_existing',
                    matchedMaterialType: 'Banner',
                    reason: '测试全部修改项被过滤后自动收敛为 reuse_direct',
                    modifications: [
                      {
                        id: 'm_invalid',
                        kind: 'add_prop',
                        targetProp: 'imageUrl', // Banner 已有该字段
                        description: '冗余字段',
                      },
                    ],
                    props: [],
                  },
                ],
              }),
            },
          },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const analyzed = await new DesignController().analyze({
      frame,
      prdContext: '倒计时右侧新增限时特惠角标，点击不跳转',
    });

    // 验证发送给模型的 payload 中包含组件库字段清单 propsFields 和 prdContext
    const reqInit = fetchMock.mock.calls[0]?.[1] as { body: string };
    const sentBody = JSON.parse(reqInit.body) as { messages: Array<{ content: string }> };
    const userMsg = JSON.parse(sentBody.messages[1]!.content) as {
      prdContext?: string;
      catalog: Array<{ type: string; propsFields: Array<{ key: string }> }>;
    };
    expect(userMsg.prdContext).toContain('限时特惠');
    const countdownMeta = userMsg.catalog.find((c) => c.type === 'Countdown');
    expect(countdownMeta?.propsFields.some((f) => f.key === 'prefixText')).toBe(true);

    // 验证护栏结果：1:10 保留 1 条合法修改项，1:20 因修改项全部被过滤自动收敛为 reuse_direct
    const countdownComp = analyzed.components.find((c) => c.id === '1:10');
    expect(countdownComp?.status).toBe('modify_existing');
    expect(countdownComp?.modifications).toHaveLength(1);
    expect(countdownComp?.modifications[0]?.targetProp).toBe('badgeText');
    expect(countdownComp?.props[0]?.helpText).toContain('促销标签');

    const bannerComp = analyzed.components.find((c) => c.id === '1:20');
    expect(bannerComp?.status).toBe('reuse_direct');
    expect(bannerComp?.modifications).toEqual([]);

    expect(analyzed.guardrails?.droppedHallucinatedModsCount).toBe(3);
    expect(analyzed.guardrails?.modifyExistingCount).toBe(1);
    expect(analyzed.guardrails?.matchedLibraryCount).toBe(1);
  });
});
