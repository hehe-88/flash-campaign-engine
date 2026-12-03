import type { PageData } from '@flash/schema-protocol';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PageRenderer, formatRemainingMs } from '../index.js';

describe('@flash/ui-materials SSR & Zero-Drift Isomorphic Rendering', () => {
  const samplePage: PageData = {
    version: 1,
    rootId: 'root',
    nodes: {
      root: {
        id: 'root',
        type: 'PageRoot',
        parentId: null,
        childrenIds: ['banner_1', 'cd_1', 'cp_1'],
        props: { title: '数码年货节', backgroundColor: '#fff5f5' },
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
          // 1 hour, 2 minutes, 5 seconds after serverNow (1_700_000_000_000)
          targetTime: 1_700_000_000_000 + (3600 + 125) * 1000,
          prefixText: '距秒杀结束仅剩',
        },
      },
      cp_1: {
        id: 'cp_1',
        type: 'CouponCard',
        parentId: 'root',
        childrenIds: [],
        props: {
          couponId: 'c_50',
          title: '大家电专享神券',
          discountCents: 5000,
          thresholdCents: 19900,
          buttonText: '立即疯抢',
        },
      },
    },
  };

  it('renders deterministic SSR HTML anchored to serverNow with anti-CLS aspect-ratio and data-node-id attributes', () => {
    const html = renderToString(
      <PageRenderer
        schema={samplePage}
        serverNow={1_700_000_000_000}
        mode="live"
        couponMap={{ c_50: { remainingStock: 88 } }}
      />,
    );

    // Anti-CLS aspect-ratio inline style present in initial SSR HTML
    expect(html).toContain('aspect-ratio:2.2');
    // Deterministic countdown digits (01:02:05) independent of local Date.now()
    expect(html).toContain('01');
    expect(html).toContain('02');
    expect(html).toContain('05');
    // Integer cents formatted cleanly (5000 cents -> 50, 19900 cents -> 199)
    expect(html).toContain('50');
    expect(html).toContain('满 ¥199 可用');
    expect(html).toContain('剩余库存 88 张');
    // Exposure & sandbox hit-testing attributes attached
    expect(html).toContain('data-node-id="cp_1"');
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
