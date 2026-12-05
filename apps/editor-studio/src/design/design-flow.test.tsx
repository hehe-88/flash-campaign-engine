import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  PageSchema,
  draftFromDesign,
  readFigmaFrame,
  type ComponentTask,
  type DesignContract,
} from '@flash/schema-protocol';
import {
  PageRenderer,
  installDesignDraft,
  installDesignRelease,
  registerMaterialRenderer,
} from '@flash/ui-materials';
import sample from '../../../../examples/design/frame.json';
import { createEditorStore } from '../store/editor-store.js';
import { fillDesignGap, insertDesignDraft, replaceNodesWithContract } from './flow.js';

const frame = readFigmaFrame(sample.fileKey, sample.nodes['1:1']);
const contract: DesignContract = {
  key: 'DisclosureTest',
  version: 1,
  title: '折叠说明',
  purpose: '展开与收起',
  matchKey: 'example-disclosure-row',
  fields: [
    { key: 'heading', label: '标题', sample: '示例', textIndex: 0 },
    { key: 'body', label: '正文', sample: '正文', textIndex: 1 },
  ],
};
function install(c: DesignContract) {
  installDesignRelease(
    {
      manifest: c,
      render: (p) => (
        <details>
          <summary>{p.heading}</summary>
          {p.body}
        </details>
      ),
    },
    registerMaterialRenderer,
  );
}
describe('设计到可用组件的验收', () => {
  it('未发布前保留缺口；发布后同位置回填；人工修改、撤销、版本和 SSR 保持一致', () => {
    const store = createEditorStore();
    insertDesignDraft(store.getState(), draftFromDesign(frame, []));
    const before = store.getState().schema;
    const gap = Object.values(before.nodes).find((n) => n.type === 'DesignGap')!;
    const heading = Object.values(before.nodes).find((n) => n.type === 'DesignText')!;
    expect((gap.props as { task: ComponentTask }).task.texts).toEqual([
      '需要带什么？',
      '带上笔记本和铅笔，其余材料由工作室提供。',
    ]);
    expect(fillDesignGap(store.getState(), gap.id, [])).toBe(false);
    store.getState().updateNodeProps(heading.id, { text: '运营改过的页头' });
    const edited = structuredClone(store.getState().schema);
    install(contract);
    expect(fillDesignGap(store.getState(), gap.id, [contract])).toBe(true);
    const filled = store.getState().schema;
    expect(filled.nodes[gap.id]?.type).toBe('design.DisclosureTest@1');
    for (const id of Object.keys(edited.nodes))
      if (id !== gap.id) expect(filled.nodes[id]).toEqual(edited.nodes[id]);
    expect(fillDesignGap(store.getState(), gap.id, [contract])).toBe(false);
    expect(PageSchema.parse(JSON.parse(JSON.stringify(filled)))).toEqual(filled);
    for (const mode of ['live', 'canvas'] as const) {
      const html = renderToStaticMarkup(<PageRenderer schema={filled} mode={mode} />);
      expect(html).toContain('<summary>需要带什么？</summary>');
      expect(html).toContain('运营改过的页头');
    }
    store.getState().undo();
    expect(store.getState().schema).toEqual(edited);
    store.getState().redo();
    expect(store.getState().schema).toEqual(filled);
    const next = { ...contract, version: 2 };
    install(next);
    const second = draftFromDesign(frame, [contract, next]);
    expect(second.nodes[gap.id]?.type).toBe('design.DisclosureTest@2');
    expect(PageSchema.parse(filled).nodes[gap.id]?.type).toBe('design.DisclosureTest@1');
  });
  it('将布局与文本组合为独立可编辑节点，保留设计属性和可见图层顺序', () => {
    const draft = draftFromDesign(frame, []);
    const stack = Object.values(draft.nodes).find((n) => n.type === 'DesignStack')!;
    expect(stack.props).toMatchObject({ gap: 18, left: 20 });
    expect(stack.childrenIds).toHaveLength(3);
    expect(draft.nodes[stack.childrenIds[0]!]!.props).toMatchObject({ text: '周末工作坊', size: 30 });
    expect(draftFromDesign(frame, [], { '1:4': { type: 'Nonexistent', props: {} } })).toEqual(draft);
  });
  it('拒绝损坏的设计图，并在加载已有草稿时校验组件版本', () => {
    expect(() =>
      draftFromDesign({ ...frame, layers: frame.layers.filter((n) => n.id !== '1:2') }, []),
    ).toThrow();
    const draft = draftFromDesign(frame, []);
    const n = Object.values(draft.nodes).find((n) => n.type === 'DesignGap')!;
    n.type = 'design.Missing@88';
    expect(PageSchema.safeParse(draft).success).toBe(false);
  });
  it('直接支持 Figma 插件导出的节点 JSON（根 COMPONENT、几何布局推断、MIXED 描边、SVG 图标与内嵌 Base64 图）', () => {
    const tinyPng =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const pluginNode = {
      type: 'COMPONENT',
      id: '7:3',
      name: 'Explore stays',
      width: 402,
      height: 400,
      fills: [{ type: 'SOLID', visible: true, color: { r: 1, g: 1, b: 1 } }],
      children: [
        {
          type: 'FRAME',
          id: '2:3',
          name: 'Header',
          x: 0,
          y: 0,
          width: 402,
          height: 44,
          strokeWeight: 'MIXED',
          children: [
            {
              type: 'TEXT',
              id: '2:14',
              name: '9:41',
              x: 24,
              y: 12,
              width: 30,
              height: 19,
              characters: '9:41',
              fontSize: 14,
              fontName: { family: 'Inter', style: 'Semi Bold', variationSettings: { wght: 600 } },
            },
            {
              type: 'FRAME',
              id: '2:15',
              name: 'pin icon',
              x: 360,
              y: 14,
              width: 16,
              height: 16,
              children: [
                {
                  type: 'VECTOR',
                  id: '2:16',
                  x: 2,
                  y: 2,
                  width: 12,
                  height: 12,
                  fills: [{ type: 'SOLID', visible: true, color: { r: 0, g: 0, b: 0 } }],
                  vectorPaths: [{ data: 'M 0 0 L 12 0 L 12 12 L 0 12 Z', windingRule: 'NONZERO' }],
                },
              ],
            },
          ],
        },
        {
          type: 'FRAME',
          id: '2:134',
          name: 'Hero card',
          x: 24,
          y: 60,
          width: 354,
          height: 180,
          cornerRadius: 18,
          fills: [{ type: 'IMAGE', visible: true, imgBase64: tinyPng }],
          children: [
            {
              type: 'TEXT',
              id: '2:142',
              name: 'Badge',
              x: 12,
              y: 140,
              width: 90,
              height: 20,
              characters: '1.2 km away',
              fontSize: 11,
            },
          ],
        },
      ],
    };

    const parsedFrame = readFigmaFrame('demo', pluginNode);
    const draft = draftFromDesign(parsedFrame, []);
    expect(Object.values(draft.nodes).filter((n) => n.type === 'DesignGap')).toHaveLength(0);
    const header = draft.nodes['fig:demo:2%3A3']!;
    expect(header.props).toMatchObject({ direction: 'row', justify: 'space-between' });
    const icon = draft.nodes['fig:demo:2%3A15']!;
    expect(icon.type).toBe('DesignImage');
    expect(String((icon.props as { src: string }).src)).toMatch(/^data:image\/svg\+xml;base64,/);
    const html = renderToStaticMarkup(<PageRenderer schema={draft} mode="live" />);
    expect(html).toContain('9:41');
    expect(html).toContain('1.2 km away');
    expect(html).toContain('background-image:url(data:image/png;base64,');
  });
  it('支持同构复用组件发布后一键替换多处画布实例，保留运营改过的文案并原子撤销', () => {
    const pluginFrame = readFigmaFrame('demo', {
      type: 'COMPONENT',
      id: '7:3',
      name: 'Explore stays',
      width: 402,
      height: 300,
      children: [
        {
          type: 'FRAME',
          id: '2:160',
          name: 'The Slow',
          x: 24,
          y: 20,
          width: 354,
          height: 72,
          children: [
            { type: 'TEXT', id: '2:163', characters: 'The Slow', fontSize: 15 },
            { type: 'TEXT', id: '2:166', characters: '$96', fontSize: 13 },
          ],
        },
        {
          type: 'FRAME',
          id: '2:170',
          name: 'Como Uma Canggu',
          x: 24,
          y: 110,
          width: 354,
          height: 72,
          children: [
            { type: 'TEXT', id: '2:173', characters: 'Como Uma Canggu', fontSize: 15 },
            { type: 'TEXT', id: '2:176', characters: '$215', fontSize: 13 },
          ],
        },
      ],
    });
    const store = createEditorStore();
    insertDesignDraft(store.getState(), draftFromDesign(pluginFrame, []));

    // 运营在替换前先微调了第一个房源的标题
    store.getState().updateNodeProps('fig:demo:2%3A163', { text: 'The Slow（限时特惠）' });
    const beforeReplace = structuredClone(store.getState().schema);

    const stayItemContract: DesignContract = {
      key: 'PopularStayListItem',
      version: 1,
      title: '热门房源列表项',
      purpose: '支持点击收藏与查看详情',
      matchKey: 'demo:group:PopularStayListItem',
      fields: [
        { key: 'name', label: '房源名', sample: 'The Slow', textIndex: 0 },
        { key: 'price', label: '价格', sample: '$96', textIndex: 1 },
      ],
    };
    installDesignRelease(
      {
        manifest: stayItemContract,
        render: (p) => (
          <article data-stay-item="true">
            <strong>{p.name}</strong>
            <span>{p.price}</span>
          </article>
        ),
      },
      registerMaterialRenderer,
    );

    const baseTask = (nodeId: string, name: string, texts: string[]): ComponentTask => ({
      fileKey: 'demo',
      nodeId,
      matchKey: 'demo:group:PopularStayListItem',
      name,
      componentName: 'PopularStayListItem',
      reusableGroup: 'PopularStayListItem',
      texts,
      properties: {},
      requirement: '支持收藏切换',
      layers: [],
    });

    const count = replaceNodesWithContract(
      store.getState(),
      [
        {
          canvasNodeId: 'fig:demo:2%3A160',
          task: baseTask('2:160', 'The Slow', ['The Slow', '$96']),
        },
        {
          canvasNodeId: 'fig:demo:2%3A170',
          task: baseTask('2:170', 'Como Uma Canggu', ['Como Uma Canggu', '$215']),
        },
      ],
      stayItemContract,
    );
    expect(count).toBe(2);
    const after = store.getState().schema;
    expect(after.nodes['fig:demo:2%3A160']?.type).toBe('design.PopularStayListItem@1');
    expect(after.nodes['fig:demo:2%3A170']?.type).toBe('design.PopularStayListItem@1');
    expect(after.nodes['fig:demo:2%3A160']?.props).toEqual({
      name: 'The Slow（限时特惠）',
      price: '$96',
    });
    expect(after.nodes['fig:demo:2%3A170']?.props).toEqual({
      name: 'Como Uma Canggu',
      price: '$215',
    });

    const html = renderToStaticMarkup(<PageRenderer schema={after} mode="live" />);
    expect(html).toContain('The Slow（限时特惠）');
    expect(html).toContain('Como Uma Canggu');
    expect(html).toContain('data-stay-item="true"');

    // 一次撤销恢复两处原始设计图层
    store.getState().undo();
    expect(store.getState().schema).toEqual(beforeReplace);
    store.getState().redo();
    expect(store.getState().schema).toEqual(after);
  });
  it('支持 @dev 本地草稿热更新替换与升级为正式版并保留已改 Props', () => {
    const simpleFrame = readFigmaFrame('demo', {
      type: 'FRAME',
      id: '1:1',
      name: 'Page',
      children: [
        {
          type: 'FRAME',
          id: '2:113',
          name: 'Search stays',
          children: [{ type: 'TEXT', id: '2:117', characters: 'Where would you like to stay?' }],
        },
      ],
    });
    const store = createEditorStore();
    insertDesignDraft(store.getState(), draftFromDesign(simpleFrame, []));

    const searchContract: DesignContract = {
      key: 'SearchBarDraftTest',
      version: 1,
      title: '搜索筛选栏',
      purpose: '搜索输入与筛选',
      matchKey: 'demo:node:2:113',
      fields: [{ key: 'placeholder', label: '提示', sample: 'Where would you like to stay?', textIndex: 0 }],
    };

    // 1. 首次加载 @dev 草稿
    installDesignDraft(
      {
        manifest: searchContract,
        render: (p) => <div data-draft-v="1">{p.placeholder}</div>,
      },
      registerMaterialRenderer,
    );
    const task: ComponentTask = {
      fileKey: 'demo',
      nodeId: '2:113',
      matchKey: 'demo:node:2:113',
      name: '搜索筛选栏',
      componentName: 'SearchBarDraftTest',
      texts: ['Where would you like to stay?'],
      properties: {},
      requirement: '搜索',
      layers: [],
    };
    expect(
      replaceNodesWithContract(
        store.getState(),
        [{ canvasNodeId: 'fig:demo:2%3A113', task }],
        searchContract,
        true,
      ),
    ).toBe(1);
    expect(store.getState().schema.nodes['fig:demo:2%3A113']?.type).toBe(
      'design.SearchBarDraftTest@dev',
    );
    expect(
      renderToStaticMarkup(<PageRenderer schema={store.getState().schema} mode="live" />),
    ).toContain('data-draft-v="1"');

    // 2. 运营在调试时改了 Props，同时开发者保存 TSX 触发 @dev 热更新重注册
    store.getState().updateNodeProps('fig:demo:2%3A113', { placeholder: '搜巴厘岛民宿' });
    installDesignDraft(
      {
        manifest: searchContract,
        render: (p) => <div data-draft-v="2">{p.placeholder}</div>,
      },
      registerMaterialRenderer,
    );
    const hotHtml = renderToStaticMarkup(
      <PageRenderer schema={store.getState().schema} mode="live" />,
    );
    expect(hotHtml).toContain('data-draft-v="2"');
    expect(hotHtml).toContain('搜巴厘岛民宿');

    // 3. 发布正式版 v1 后从 @dev 无缝升级，保留运营改过的 Props
    installDesignRelease(
      {
        manifest: searchContract,
        render: (p) => <div data-release-v="1">{p.placeholder}</div>,
      },
      registerMaterialRenderer,
    );
    expect(
      replaceNodesWithContract(
        store.getState(),
        [{ canvasNodeId: 'fig:demo:2%3A113', task }],
        searchContract,
        false,
      ),
    ).toBe(1);
    expect(store.getState().schema.nodes['fig:demo:2%3A113']?.type).toBe(
      'design.SearchBarDraftTest@1',
    );
    expect(store.getState().schema.nodes['fig:demo:2%3A113']?.props).toEqual({
      placeholder: '搜巴厘岛民宿',
    });
  });
  it('支持 text / image / number / boolean / list 五种强类型 Props 契约绑定与渲染', () => {
    const typedContract: DesignContract = {
      key: 'TypedStayCardTest',
      version: 1,
      title: '强类型房源卡片',
      purpose: '验证五种基础 Props 类型',
      matchKey: 'demo:node:typed-card',
      fields: [
        { key: 'title', label: '标题', type: 'text', sample: 'The Palm House', textIndex: 0 },
        { key: 'cover', label: '封面图', type: 'image', sample: 'https://cdn.example.com/a.jpg' },
        { key: 'price', label: '价格', type: 'number', sample: 128, textIndex: 1 },
        { key: 'favorited', label: '已收藏', type: 'boolean', sample: true },
        { key: 'tags', label: '标签列表', type: 'list', sample: ['All stays', 'Hotels', 'Villas'] },
      ],
    };
    installDesignRelease(
      {
        manifest: typedContract,
        render: (p) => (
          <section data-typed-card="true">
            <img src={String(p.cover)} alt={String(p.title)} />
            <h3>{String(p.title)}</h3>
            <span>${Number(p.price)}</span>
            <span>{p.favorited ? 'SAVED' : 'UNSAVED'}</span>
            <ul>
              {(p.tags as string[]).map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </section>
        ),
      },
      registerMaterialRenderer,
    );

    const frame = readFigmaFrame('demo', {
      type: 'FRAME',
      id: '1:1',
      name: 'Page',
      children: [
        {
          type: 'FRAME',
          id: '9:1',
          name: 'Card',
          children: [
            { type: 'TEXT', id: '9:2', characters: 'Villa Bali' },
            { type: 'TEXT', id: '9:3', characters: '$199' },
          ],
        },
      ],
    });
    const store = createEditorStore();
    insertDesignDraft(store.getState(), draftFromDesign(frame, []));

    const task: ComponentTask = {
      fileKey: 'demo',
      nodeId: '9:1',
      matchKey: 'demo:node:typed-card',
      name: 'Card',
      componentName: 'TypedStayCardTest',
      texts: ['Villa Bali', '$199'],
      properties: {},
      requirement: '测试强类型',
      layers: [
        {
          id: '9:9',
          name: 'Cover',
          kind: 'image',
          image: { src: 'https://cdn.example.com/bali.jpg', alt: 'Cover', ratio: 1.5 },
          children: [],
        },
      ],
    };

    expect(
      replaceNodesWithContract(
        store.getState(),
        [{ canvasNodeId: 'fig:demo:9%3A1', task }],
        typedContract,
        false,
      ),
    ).toBe(1);

    const node = store.getState().schema.nodes['fig:demo:9%3A1']!;
    expect(node.props).toEqual({
      title: 'Villa Bali',
      cover: 'https://cdn.example.com/bali.jpg',
      price: 199,
      favorited: true,
      tags: ['Villa Bali', '$199'],
    });
    const html = renderToStaticMarkup(
      <PageRenderer schema={store.getState().schema} mode="live" />,
    );
    expect(html).toContain('Villa Bali');
    expect(html).toContain('$199');
    expect(html).toContain('SAVED');
    expect(html).toContain('https://cdn.example.com/bali.jpg');
  });
});
