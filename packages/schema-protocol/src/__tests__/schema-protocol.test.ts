import { describe, expect, it } from 'vitest';
import {
  ComponentNodeSchema,
  FLASH_CANVAS_RPC_NAMESPACE,
  PageSchema,
  type RawPageData,
  isCanvasRpcEnvelope,
  validatePageTree,
} from '../index.js';

describe('@flash/schema-protocol', () => {
  describe('Baseline: Built-in PageRoot & Anti-CLS Banner', () => {
    it('accepts valid Banner with positive aspectRatio', () => {
      const res = ComponentNodeSchema.safeParse({
        id: 'banner_1',
        type: 'Banner',
        parentId: 'root',
        childrenIds: [],
        props: {
          imageUrl: 'https://cdn.example.com/hero.webp',
          aspectRatio: 2.08,
        },
      });
      expect(res.success).toBe(true);
    });

    it('rejects Banner when aspectRatio <= 0 to prevent CLS layout shift', () => {
      const res = ComponentNodeSchema.safeParse({
        id: 'banner_bad',
        type: 'Banner',
        parentId: 'root',
        childrenIds: [],
        props: {
          imageUrl: 'https://cdn.example.com/hero.webp',
          aspectRatio: 0,
        },
      });
      expect(res.success).toBe(false);
    });
  });

  describe('Task 1.1: Marketing Material Schemas (Countdown / CouponCard / ProductGrid)', () => {
    it('parses Countdown node and applies default prefixText', () => {
      const res = ComponentNodeSchema.safeParse({
        id: 'cd_1',
        type: 'Countdown',
        parentId: 'root',
        childrenIds: [],
        props: {
          targetTime: 1798732800000,
        },
      });
      expect(res.success).toBe(true);
      if (res.success) {
        const props = res.data.props as { prefixText?: string };
        expect(props.prefixText).toBe('距活动结束还剩');
      }
    });

    it('accepts valid CouponCard (both threshold > 0 and no-threshold = 0)', () => {
      const fullReduction = ComponentNodeSchema.safeParse({
        id: 'cp_1',
        type: 'CouponCard',
        parentId: 'root',
        childrenIds: [],
        props: {
          couponId: 'coupon_2026_ny',
          title: '满199减50神券',
          discountCents: 5000,
          thresholdCents: 19900,
        },
      });
      const noThreshold = ComponentNodeSchema.safeParse({
        id: 'cp_2',
        type: 'CouponCard',
        parentId: 'root',
        childrenIds: [],
        props: {
          couponId: 'coupon_free',
          title: '无门槛立减10元',
          discountCents: 1000,
          thresholdCents: 0,
        },
      });
      expect(fullReduction.success).toBe(true);
      expect(noThreshold.success).toBe(true);
    });

    it('rejects CouponCard with float cents or discountCents > thresholdCents (when threshold > 0)', () => {
      const validControl = ComponentNodeSchema.safeParse({
        id: 'cp_ok',
        type: 'CouponCard',
        parentId: 'root',
        childrenIds: [],
        props: {
          couponId: 'c0',
          title: '满100减20正常券',
          discountCents: 2000,
          thresholdCents: 10000,
        },
      });
      const floatPrice = ComponentNodeSchema.safeParse({
        id: 'cp_float',
        type: 'CouponCard',
        parentId: 'root',
        childrenIds: [],
        props: {
          couponId: 'c1',
          title: '浮点数金额错误示范',
          discountCents: 19.9,
          thresholdCents: 10000,
        },
      });
      const invertedThreshold = ComponentNodeSchema.safeParse({
        id: 'cp_inverted',
        type: 'CouponCard',
        parentId: 'root',
        childrenIds: [],
        props: {
          couponId: 'c2',
          title: '满50减100配置事故',
          discountCents: 10000,
          thresholdCents: 5000,
        },
      });
      expect(validControl.success).toBe(true);
      expect(floatPrice.success).toBe(false);
      expect(invertedThreshold.success).toBe(false);
    });

    it('validates ProductGrid columns (1|2|3) and non-empty items in integer cents', () => {
      const validGrid = ComponentNodeSchema.safeParse({
        id: 'grid_1',
        type: 'ProductGrid',
        parentId: 'root',
        childrenIds: [],
        props: {
          columns: 2,
          items: [
            {
              id: 'sku_1001',
              name: '降噪蓝牙耳机 Pro',
              imageUrl: 'https://cdn.example.com/earbuds.webp',
              priceCents: 29900,
              originalPriceCents: 49900,
            },
          ],
        },
      });
      const emptyGrid = ComponentNodeSchema.safeParse({
        id: 'grid_empty',
        type: 'ProductGrid',
        parentId: 'root',
        childrenIds: [],
        props: {
          columns: 2,
          items: [],
        },
      });
      const invalidColumns = ComponentNodeSchema.safeParse({
        id: 'grid_col4',
        type: 'ProductGrid',
        parentId: 'root',
        childrenIds: [],
        props: {
          columns: 4,
          items: [
            {
              id: 'sku_1001',
              name: '降噪蓝牙耳机 Pro',
              imageUrl: 'https://cdn.example.com/earbuds.webp',
              priceCents: 29900,
            },
          ],
        },
      });

      expect(validGrid.success).toBe(true);
      expect(emptyGrid.success).toBe(false);
      expect(invalidColumns.success).toBe(false);
    });
  });

  describe('Task 1.2: Bidirectional Flat-Tree Invariants (validatePageTree & PageSchema)', () => {
    const createValidRawPage = (): RawPageData => ({
      version: 1,
      rootId: 'root',
      nodes: {
        root: {
          id: 'root',
          type: 'PageRoot',
          parentId: null,
          childrenIds: ['b1', 'b2'],
          props: { title: '年货节主会场', backgroundColor: '#fff0f0' },
        },
        b1: {
          id: 'b1',
          type: 'Banner',
          parentId: 'root',
          childrenIds: [],
          props: { imageUrl: 'https://cdn.example.com/1.webp', aspectRatio: 2 },
        },
        b2: {
          id: 'b2',
          type: 'Banner',
          parentId: 'root',
          childrenIds: [],
          props: { imageUrl: 'https://cdn.example.com/2.webp', aspectRatio: 1.5 },
        },
      },
    });

    it('passes valid bidirectional flat tree with 0 issues', () => {
      const raw = createValidRawPage();
      expect(validatePageTree(raw)).toEqual([]);
      expect(PageSchema.safeParse(raw).success).toBe(true);
    });

    it('detects KEY_ID_MISMATCH and INVALID_ROOT', () => {
      const badRoot = createValidRawPage();
      badRoot.rootId = 'missing_root';
      expect(validatePageTree(badRoot).some((i) => i.code === 'INVALID_ROOT')).toBe(true);

      const keyMismatch = createValidRawPage();
      keyMismatch.nodes.b1 = {
        ...keyMismatch.nodes.b1!,
        id: 'tampered_id',
      };
      expect(validatePageTree(keyMismatch).some((i) => i.code === 'KEY_ID_MISMATCH')).toBe(true);
    });

    it('detects DANGLING_CHILD and BROKEN_PARENT_LINK', () => {
      const dangling = createValidRawPage();
      dangling.nodes.root!.childrenIds.push('ghost_node');
      expect(validatePageTree(dangling).some((i) => i.code === 'DANGLING_CHILD')).toBe(true);

      const brokenParent = createValidRawPage();
      brokenParent.nodes.b1!.parentId = 'b2';
      expect(validatePageTree(brokenParent).some((i) => i.code === 'BROKEN_PARENT_LINK')).toBe(true);
    });

    it('detects CYCLE_OR_SHARED_NODE without stack overflow and rejects in PageSchema.safeParse', () => {
      const cyclic = createValidRawPage();
      // Construct cycle: root -> b1 -> b2 -> b1
      cyclic.nodes.root!.childrenIds = ['b1'];
      cyclic.nodes.b1!.childrenIds = ['b2'];
      cyclic.nodes.b2!.parentId = 'b1';
      cyclic.nodes.b2!.childrenIds = ['b1'];

      const issues = validatePageTree(cyclic);
      expect(issues.some((i) => i.code === 'CYCLE_OR_SHARED_NODE')).toBe(true);

      const parsed = PageSchema.safeParse(cyclic);
      expect(parsed.success).toBe(false);
    });

    it('detects unreachable ORPHAN_NODE left behind in nodes map', () => {
      const withOrphan = createValidRawPage();
      withOrphan.nodes.orphan_banner = {
        id: 'orphan_banner',
        type: 'Banner',
        parentId: 'root',
        childrenIds: [],
        props: { imageUrl: 'https://cdn.example.com/orphan.webp', aspectRatio: 2 },
      };

      const issues = validatePageTree(withOrphan);
      expect(issues.some((i) => i.code === 'ORPHAN_NODE' && i.nodeId === 'orphan_banner')).toBe(true);
    });
  });

  describe('Task 1.3: iframe Sandbox RPC Envelope Type Guard', () => {
    it('accepts standard FLASH_CANVAS_RPC_V1 envelopes and filters out browser/extension noise', () => {
      expect(
        isCanvasRpcEnvelope({
          namespace: FLASH_CANVAS_RPC_NAMESPACE,
          kind: 'request',
          id: 'req_01',
          action: 'APPLY_PATCH',
          payload: {},
        }),
      ).toBe(true);

      // Browser / extension / malformed payloads must safely return false without throwing
      expect(isCanvasRpcEnvelope(null)).toBe(false);
      expect(isCanvasRpcEnvelope(undefined)).toBe(false);
      expect(isCanvasRpcEnvelope('webpackHotUpdate')).toBe(false);
      expect(isCanvasRpcEnvelope([1, 2, 3])).toBe(false);
      expect(
        isCanvasRpcEnvelope({
          source: 'react-devtools-content-script',
          payload: { event: 'sync' },
        }),
      ).toBe(false);
      expect(
        isCanvasRpcEnvelope({
          namespace: FLASH_CANVAS_RPC_NAMESPACE,
          kind: 'unknown_kind',
          id: 'req_02',
          action: 'PING',
        }),
      ).toBe(false);
      expect(
        isCanvasRpcEnvelope({
          namespace: FLASH_CANVAS_RPC_NAMESPACE,
          kind: 'event',
          id: '',
          action: '',
        }),
      ).toBe(false);
    });
  });
});
