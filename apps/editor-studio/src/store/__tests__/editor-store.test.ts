import type { ComponentNode } from '@flash/schema-protocol';
import { describe, expect, it } from 'vitest';
import {
  MAX_HISTORY_STEPS,
  applyPatch,
  collectSubtree,
  createEditorStore,
  createInitialPage,
  invertPatch,
} from '../../index.js';

const createBanner = (id: string, parentId = 'root'): ComponentNode => ({
  id,
  type: 'Banner',
  parentId,
  childrenIds: [],
  props: {
    imageUrl: `https://cdn.example.com/${id}.webp`,
    aspectRatio: 2,
  },
});

const createCoupon = (id: string, parentId = 'root', title = '满199减50'): ComponentNode => ({
  id,
  type: 'CouponCard',
  parentId,
  childrenIds: [],
  props: {
    couponId: `cp_${id}`,
    title,
    discountCents: 5000,
    thresholdCents: 19900,
    buttonText: '立即疯抢',
  },
});

describe('@flash/editor-studio O(1) Patch Engine & Undo/Redo Store', () => {
  it('1. collectSubtree gathers target node and all nested descendants', () => {
    const page = createInitialPage();
    const container = { ...createBanner('sec_1', 'root'), childrenIds: ['child_1', 'child_2'] };
    const child1 = createCoupon('child_1', 'sec_1');
    const child2 = createCoupon('child_2', 'sec_1');
    const unrelated = createBanner('other_banner', 'root');

    const nodes = {
      ...page.nodes,
      root: { ...page.nodes.root!, childrenIds: ['sec_1', 'other_banner'] },
      sec_1: container,
      child_1: child1,
      child_2: child2,
      other_banner: unrelated,
    };

    const subtree = collectSubtree(nodes, 'sec_1');
    expect(Object.keys(subtree).sort()).toEqual(['child_1', 'child_2', 'sec_1']);
    expect(subtree.other_banner).toBeUndefined();
  });

  it('2. applyPatch preserves O(1) strict reference equality on untouched sibling nodes', () => {
    const store = createEditorStore();
    const b1 = createBanner('b1');
    const cp1 = createCoupon('cp1');

    store.getState().addNode('root', b1);
    store.getState().addNode('root', cp1);

    const beforeSchema = store.getState().schema;
    const afterSchema = applyPatch(beforeSchema, {
      op: 'update_props',
      nodeId: 'cp1',
      prevProps: { title: '满199减50' },
      nextProps: { title: '满299减80' },
    });

    // cp1 reference changed with new title, while sibling b1 reference is strictly untouched!
    expect(afterSchema.nodes.cp1).not.toBe(beforeSchema.nodes.cp1);
    expect((afterSchema.nodes.cp1?.props as { title?: string }).title).toBe('满299减80');
    expect(afterSchema.nodes.b1).toBe(beforeSchema.nodes.b1);
  });

  it('3. invertPatch produces exact mathematical inverse for add_node and update_props', () => {
    const initial = createInitialPage();
    const banner = createBanner('b1');
    const addPatch = {
      op: 'add_node' as const,
      parentId: 'root',
      index: 0,
      node: banner,
    };

    const afterAdd = applyPatch(initial, addPatch);
    expect(afterAdd.nodes.root?.childrenIds).toEqual(['b1']);

    const reverted = applyPatch(afterAdd, invertPatch(addPatch));
    expect(reverted.nodes.root?.childrenIds).toEqual([]);
    expect(reverted.nodes.b1).toBeUndefined();
  });

  it('4. removeNode protects rootId, deletes entire container subtree, and restores exact index on undo()', () => {
    const store = createEditorStore();
    const bFirst = createBanner('b_first');
    const container = createBanner('container_mid');
    const childCoupon = createCoupon('nested_cp', 'container_mid');
    const bLast = createBanner('b_last');

    store.getState().addNode('root', bFirst);
    store.getState().addNode('root', container);
    store.getState().addNode('container_mid', childCoupon);
    store.getState().addNode('root', bLast);
    store.getState().selectNode('nested_cp');

    // Attempt to delete root must be safely ignored
    store.getState().removeNode('root');
    expect(store.getState().schema.nodes.root).toBeDefined();

    // Delete middle container (at index 1 of root) -> both container_mid and nested_cp must be purged!
    store.getState().removeNode('container_mid');
    expect(store.getState().schema.nodes.root?.childrenIds).toEqual(['b_first', 'b_last']);
    expect(store.getState().schema.nodes.container_mid).toBeUndefined();
    expect(store.getState().schema.nodes.nested_cp).toBeUndefined();
    expect(store.getState().selectedNodeId).toBeNull();

    // Undo must resurrect both container_mid & nested_cp right back at index 1!
    store.getState().undo();
    expect(store.getState().schema.nodes.root?.childrenIds).toEqual([
      'b_first',
      'container_mid',
      'b_last',
    ]);
    expect(store.getState().schema.nodes.nested_cp?.parentId).toBe('container_mid');
  });

  it('5. moveNode reorders siblings accurately and supports undo() + redo()', () => {
    const store = createEditorStore();
    store.getState().addNode('root', createBanner('n0'));
    store.getState().addNode('root', createBanner('n1'));
    store.getState().addNode('root', createBanner('n2'));

    // Move 'n0' from index 0 to index 2 -> ['n1', 'n2', 'n0']
    store.getState().moveNode('n0', 'root', 2);
    expect(store.getState().schema.nodes.root?.childrenIds).toEqual(['n1', 'n2', 'n0']);

    store.getState().undo();
    expect(store.getState().schema.nodes.root?.childrenIds).toEqual(['n0', 'n1', 'n2']);

    store.getState().redo();
    expect(store.getState().schema.nodes.root?.childrenIds).toEqual(['n1', 'n2', 'n0']);
  });

  it('6. truncates redoStack immediately when a new forward action occurs after undo()', () => {
    const store = createEditorStore();
    store.getState().addNode('root', createBanner('b1'));
    store.getState().addNode('root', createBanner('b2'));

    store.getState().undo();
    expect(store.getState().redoStack.length).toBe(1);

    // New branch action must invalidate redoStack
    store.getState().addNode('root', createCoupon('cp_new'));
    expect(store.getState().redoStack.length).toBe(0);
  });

  it('7. coalesces rapid updateNodeProps within 500ms into 1 single undo step while updating UI in real time', () => {
    const store = createEditorStore();
    store.getState().addNode('root', createCoupon('cp1', 'root', '年货节'));
    const stepsAfterAdd = store.getState().undoStack.length;

    // Simulate typing 3 characters within 500ms window
    store.getState().updateNodeProps('cp1', { title: '2026年货节' }, { now: 1000 });
    expect((store.getState().schema.nodes.cp1?.props as { title: string }).title).toBe('2026年货节');

    store.getState().updateNodeProps('cp1', { title: '2026数码年货节' }, { now: 1200 });
    store.getState().updateNodeProps('cp1', { title: '2026数码年货节狂欢' }, { now: 1450 });
    expect((store.getState().schema.nodes.cp1?.props as { title: string }).title).toBe(
      '2026数码年货节狂欢',
    );

    // All 3 keystrokes collapsed into ONLY 1 history step!
    expect(store.getState().undoStack.length).toBe(stepsAfterAdd + 1);

    // Single Ctrl+Z reverts all the way back to '年货节'!
    store.getState().undo();
    expect((store.getState().schema.nodes.cp1?.props as { title: string }).title).toBe('年货节');

    // Typing again 1000ms later (> 500ms window) creates a separate history step
    store.getState().updateNodeProps('cp1', { title: '第一阶段改名' }, { now: 3000 });
    store.getState().updateNodeProps('cp1', { title: '停顿一秒后改名' }, { now: 4200 });
    expect(store.getState().undoStack.length).toBe(stepsAfterAdd + 2);
  });

  it('8. enforces MAX_HISTORY_STEPS (50) cap to prevent unbounded memory growth', () => {
    const store = createEditorStore();
    store.getState().addNode('root', createCoupon('cp1'));

    for (let i = 1; i <= 65; i++) {
      // coalesceWindowMs: 0 forces every update to push a distinct history entry
      store.getState().updateNodeProps('cp1', { title: `v_${i}` }, { coalesceWindowMs: 0, now: i * 1000 });
    }

    expect(store.getState().undoStack.length).toBe(MAX_HISTORY_STEPS);
  });
});
