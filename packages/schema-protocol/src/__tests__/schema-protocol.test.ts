import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ComponentNodeSchema,
  PageSchema,
  type RawPageData,
  defineMaterial,
  extractBoundResources,
  materialRegistry,
  validatePageTree,
} from '../index.js';

describe('@flash/schema-protocol Open Microkernel Registry & Topology Invariants', () => {
  it('1. supports zero-kernel-modification external material registration via defineMaterial', () => {
    defineMaterial({
      type: 'DynamicExtWidget',
      title: '外部动态扩展物料',
      category: 'interactive',
      layer: 'flow',
      isContainer: false,
      aiHint: '用于测试微内核开放注册协议',
      propsSchema: z.object({
        poolId: z.string().min(1),
        label: z.string().default('立即参与'),
      }),
      defaultProps: () => ({ poolId: 'pool_01', label: '立即参与' }),
      fields: [
        {
          key: 'poolId',
          label: '关联外部资源池',
          kind: 'resource-ref',
          provider: 'ext_pool',
          multiple: false,
        },
      ],
    });

    const parsed = ComponentNodeSchema.safeParse({
      id: 'ext_1',
      type: 'DynamicExtWidget',
      parentId: 'root',
      childrenIds: [],
      props: { poolId: 'pool_99' },
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect((parsed.data.props as { label?: string }).label).toBe('立即参与');
    }

    const agentCatalog = materialRegistry.exportCatalogForAgent();
    expect(agentCatalog.some((m) => m.type === 'DynamicExtWidget')).toBe(true);
    expect(agentCatalog.some((m) => m.type === 'Banner')).toBe(true);
    expect(agentCatalog.some((m) => m.type === 'Countdown')).toBe(true);
  });

  it('2. validates nested component trees and extracts generic resource bindings', () => {
    const raw: RawPageData = {
      version: 1,
      rootId: 'root',
      nodes: {
        root: {
          id: 'root',
          type: 'PageRoot',
          parentId: null,
          childrenIds: ['sec_1'],
          props: { title: '组件树契约测试页', backgroundColor: '#f8fafc' },
        },
        sec_1: {
          id: 'sec_1',
          type: 'SectionContainer',
          parentId: 'root',
          childrenIds: ['banner_1', 'ext_node'],
          props: { title: '主区块', themeColor: '#2563eb' },
        },
        banner_1: {
          id: 'banner_1',
          type: 'Banner',
          parentId: 'sec_1',
          childrenIds: [],
          props: { imageUrl: 'https://cdn.example.com/banner.webp', aspectRatio: 2.1 },
        },
        ext_node: {
          id: 'ext_node',
          type: 'DynamicExtWidget',
          parentId: 'sec_1',
          childrenIds: [],
          props: { poolId: 'pool_88', label: '参与' },
        },
      },
    };

    expect(validatePageTree(raw)).toEqual([]);
    expect(PageSchema.safeParse(raw).success).toBe(true);
    expect(extractBoundResources(raw)).toEqual({
      ext_pool: ['pool_88'],
    });
  });

  it('3. rejects unregistered node types and LEAF_HAS_CHILDREN violations', () => {
    expect(
      ComponentNodeSchema.safeParse({
        id: 'u1',
        type: 'UnknownGhostWidget',
        parentId: 'root',
        childrenIds: [],
        props: {},
      }).success,
    ).toBe(false);

    const leafBad: RawPageData = {
      version: 1,
      rootId: 'root',
      nodes: {
        root: {
          id: 'root',
          type: 'PageRoot',
          parentId: null,
          childrenIds: ['b1'],
          props: { title: '测试页', backgroundColor: '#ffffff' },
        },
        b1: {
          id: 'b1',
          type: 'Banner',
          parentId: 'root',
          childrenIds: ['b2'],
          props: { imageUrl: 'https://cdn.example.com/1.webp', aspectRatio: 2 },
        },
        b2: {
          id: 'b2',
          type: 'Banner',
          parentId: 'b1',
          childrenIds: [],
          props: { imageUrl: 'https://cdn.example.com/2.webp', aspectRatio: 2 },
        },
      },
    };

    expect(validatePageTree(leafBad).some((i) => i.code === 'LEAF_HAS_CHILDREN')).toBe(true);
  });

  it('4. supports 4-state component analysis, structured modification list, legacy matched compat, and DevWorkPlan aggregation', async () => {
    const {
      buildDevWorkPlanFromAnalysis,
      designAnalysisSchema,
      designContractSchema,
    } = await import('../index.js');

    const analysis = designAnalysisSchema.parse({
      summary: '含直接复用、已有组件增量改造与同构新组件',
      source: 'agent',
      components: [
        {
          id: 'n1',
          canvasNodeId: 'fig:demo:n1',
          componentName: 'HeroBanner',
          title: '活动头图',
          category: 'business',
          status: 'matched', // 历史值应自动归一化为 reuse_direct
          matchedMaterialType: 'Banner',
          reason: '与标准头图能力一致',
          props: [
            {
              key: 'imageUrl',
              label: '头图地址',
              type: 'image',
              sample: 'https://cdn.example.com/hero.png',
              helpText: '主会场顶部横幅图片',
              required: true,
            },
          ],
        },
        {
          id: 'n2',
          canvasNodeId: 'fig:demo:n2',
          componentName: 'PromoCountdown',
          title: '带角标倒计时',
          category: 'interactive',
          status: 'modify_existing',
          matchedMaterialType: 'Countdown',
          reason: '老倒计时组件缺少右上角活动角标字段',
          props: [
            { key: 'prefixText', label: '前缀文案', type: 'text', sample: '距秒杀结束' },
            {
              key: 'badgeText',
              label: '活动角标',
              type: 'text',
              sample: '限时特惠',
              helpText: '显示在倒计时条右侧的短标签，留空则隐藏',
            },
          ],
          modifications: [
            {
              id: 'mod_badge',
              kind: 'add_prop',
              targetProp: 'badgeText',
              label: '活动角标',
              propType: 'text',
              sample: '限时特惠',
              description: '在倒计时条右侧新增可选角标 badgeText，保持兼容',
              breaking: false,
            },
          ],
        },
        {
          id: 'n3',
          canvasNodeId: 'fig:demo:n3',
          componentName: 'StayCard',
          title: '房源卡片 1',
          category: 'business',
          status: 'new_component',
          reusableGroup: 'StayCardGroup',
          reason: '业务卡片需新开发',
          interaction: '点击收藏图标切换收藏态',
          props: [{ key: 'title', label: '房源名', type: 'text', sample: '海景木屋' }],
        },
        {
          id: 'n4',
          canvasNodeId: 'fig:demo:n4',
          componentName: 'StayCard',
          title: '房源卡片 2',
          category: 'business',
          status: 'new_component',
          reusableGroup: 'StayCardGroup',
          reason: '同构房源卡片',
          interaction: '点击收藏图标切换收藏态',
          props: [{ key: 'title', label: '房源名', type: 'text', sample: '山林别墅' }],
        },
      ],
    });

    expect(analysis.components[0]?.status).toBe('reuse_direct');

    const plan = buildDevWorkPlanFromAnalysis(analysis, 'demo-campaign');
    expect(plan.directReuseItems).toHaveLength(1);
    expect(plan.directReuseItems[0]?.materialType).toBe('Banner');
    expect(plan.directReuseItems[0]?.propBindings).toEqual({
      imageUrl: 'https://cdn.example.com/hero.png',
    });

    // 1 个 modify_existing + 2 个同构 StayCard 聚合为 1 个 create_new = 共 2 个研发任务
    expect(plan.devTasks).toHaveLength(2);
    const modifyTask = plan.devTasks.find((t) => t.action === 'modify_existing');
    expect(modifyTask?.baseMaterialType).toBe('Countdown');
    expect(modifyTask?.approvedModifications).toHaveLength(1);

    const newTask = plan.devTasks.find((t) => t.action === 'create_new');
    expect(newTask?.targetCanvasNodeIds).toEqual(['fig:demo:n3', 'fig:demo:n4']);

    const contract = designContractSchema.parse({
      key: 'StayCard',
      version: 1,
      title: '房源卡片',
      purpose: '展示房源并支持收藏',
      matchKey: 'demo:group:StayCardGroup',
      fields: [
        {
          key: 'title',
          label: '房源名称',
          type: 'text',
          sample: '海景木屋',
          helpText: '展示在卡片主标题位置，建议不超过 14 字',
          required: true,
        },
      ],
    });
    expect(contract.fields[0]?.helpText).toContain('主标题');
  });
});
