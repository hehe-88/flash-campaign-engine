import type { PageData } from '@flash/schema-protocol';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PageRenderer, formatRemainingMs } from '../index.js';

describe('@flash/ui-materials Standard Component Library SSR Rendering', () => {
  const samplePage: PageData = {
    version: 1,
    rootId: 'root',
    nodes: {
      root: {
        id: 'root',
        type: 'PageRoot',
        parentId: null,
        childrenIds: ['banner_1', 'cd_1', 'sec_1'],
        props: { title: '标准组件库渲染验证', backgroundColor: '#f8fafc' },
      },
      banner_1: {
        id: 'banner_1',
        type: 'Banner',
        parentId: 'root',
        childrenIds: [],
        props: { imageUrl: 'https://cdn.example.com/hero.webp', aspectRatio: 2.2 },
      },
      cd_1: {
        id: 'cd_1',
        type: 'Countdown',
        parentId: 'root',
        childrenIds: [],
        props: {
          targetTime: 1_700_000_000_000 + (3600 + 125) * 1000,
          prefixText: '距活动结束仅剩',
        },
      },
      sec_1: {
        id: 'sec_1',
        type: 'SectionContainer',
        parentId: 'root',
        childrenIds: ['tabs_1'],
        props: {
          title: '核心组件区块',
          subtitle: '复用组件库示例',
          badgeText: 'REUSE',
          themeColor: '#2563eb',
        },
      },
      tabs_1: {
        id: 'tabs_1',
        type: 'TabsContainer',
        parentId: 'sec_1',
        childrenIds: [],
        props: {
          tabs: [
            { id: 't1', label: '热门房源' },
            { id: 't2', label: '精品别墅' },
          ],
          defaultActiveIndex: 0,
          activeColor: '#2563eb',
        },
      },
    },
  };

  it('renders built-in reusable component library cleanly in SSR', () => {
    const html = renderToString(
      <PageRenderer schema={samplePage} serverNow={1_700_000_000_000} mode="live" />,
    );

    expect(html).toContain('aspect-ratio:2.2');
    expect(html).toContain('核心组件区块');
    expect(html).toContain('01');
    expect(html).toContain('02');
    expect(html).toContain('05');
    expect(html).toContain('热门房源');
    expect(html).toContain('精品别墅');
    expect(html).toContain('data-node-id="sec_1"');
  });

  it('formats zero/expired remainingMs cleanly', () => {
    expect(formatRemainingMs(0)).toEqual({
      days: '00',
      hours: '00',
      minutes: '00',
      seconds: '00',
      ended: true,
    });
  });
});
