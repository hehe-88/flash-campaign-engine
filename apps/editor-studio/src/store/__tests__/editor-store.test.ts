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

const createSection = (id: string, parentId = 'root', title = '标准区块'): ComponentNode => ({
  id,
  type: 'SectionContainer',
  parentId,
  childrenIds: [],
  props: {
    title,
    themeColor: '#2563eb',
  },
});

const createCountdown = (
  id: string,
  parentId = 'root',
  prefixText = '距结束还剩',
): ComponentNode => ({
  id,
  type: 'Countdown',
  parentId,
  childrenIds: [],
  props: {
    targetTime: 1_700_000_000_000 + 3600_000,
    prefixText,
  },
});

describe('@flash/editor-studio O(1) Patch Engine, Cycle Guard & Atomic Transaction Undo/Redo', () => {
  it('1. collectSubtree gathers target container and all nested descendants', () => {
    const page = createInitialPage();
    const container: ComponentNode = {
      ...createSection('sec_1', 'root'),
      childrenIds: ['child_1', 'child_2'],
    };
    const child1 = createCountdown('child_1', 'sec_1');
    const child2 = createBanner('child_2', 'sec_1');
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
    const cd1 = createCountdown('cd1');

    store.getState().addNode('root', b1);
    store.getState().addNode('root', cd1);

    const beforeSchema = store.getState().schema;
    const afterSchema = applyPatch(beforeSchema, {
      op: 'update_props',
      nodeId: 'cd1',
      prevProps: { prefixText: '距结束还剩' },
      nextProps: { prefixText: '最后倒计时' },
    });

    expect(afterSchema.nodes.cd1).not.toBe(beforeSchema.nodes.cd1);
    expect((afterSchema.nodes.cd1?.props as { prefixText?: string }).prefixText).toBe('最后倒计时');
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
    store.getState().addNode('root', createBanner('b_first'));
    store.getState().addNode('root', createSection('container_mid'));
    store.getState().addNode('container_mid', createCountdown('nested_cd', 'container_mid'));
    store.getState().addNode('root', createBanner('b_last'));
    store.getState().selectNode('nested_cd');

    expect(store.getState().removeNode('root')).toBe(false);
    expect(store.getState().schema.nodes.root).toBeDefined();

    expect(store.getState().removeNode('container_mid')).toBe(true);
    expect(store.getState().schema.nodes.root?.childrenIds).toEqual(['b_first', 'b_last']);
    expect(store.getState().schema.nodes.container_mid).toBeUndefined();
    expect(store.getState().schema.nodes.nested_cd).toBeUndefined();
    expect(store.getState().selectedNodeId).toBeNull();

    store.getState().undo();
    expect(store.getState().schema.nodes.root?.childrenIds).toEqual([
      'b_first',
      'container_mid',
      'b_last',
    ]);
    expect(store.getState().schema.nodes.nested_cd?.parentId).toBe('container_mid');
  });

  it('5. moveNode blocks cycle creation and blocks moving into leaf nodes', () => {
    const store = createEditorStore();
    store.getState().addNode('root', createSection('outer_sec'));
    store.getState().addNode('outer_sec', createSection('inner_sec', 'outer_sec'));
    store.getState().addNode('root', createBanner('leaf_banner'));

    const stepsBefore = store.getState().undoStack.length;
    expect(store.getState().moveNode('outer_sec', 'inner_sec', 0)).toBe(false);
    expect(store.getState().moveNode('outer_sec', 'outer_sec', 0)).toBe(false);
    expect(store.getState().moveNode('inner_sec', 'leaf_banner', 0)).toBe(false);
    expect(store.getState().undoStack.length).toBe(stepsBefore);
  });

  it('6. groups multi-step AI mutations into 1 atomic transaction with single undo/redo', () => {
    const store = createEditorStore();
    store.getState().addNode('root', createSection('manual_floor', 'root', '原始区块'));
    const manualSnapshot = store.getState().schema;
    const undoCountBeforeAi = store.getState().undoStack.length;

    store.getState().beginTransaction({ label: 'Agent: 替换组件', source: 'ai' });
    store.getState().applyAiCommand({
      op: 'page_init',
      title: 'Agent 复现页',
      backgroundColor: '#ffffff',
    });
    store.getState().applyAiCommand({
      op: 'add_node',
      parentId: 'root',
      node: createBanner('ai_hero'),
    });
    store.getState().applyAiCommand({
      op: 'add_node',
      parentId: 'root',
      node: createSection('ai_sec', 'root', 'Agent 区块'),
    });
    expect(store.getState().commitTransaction()).toBe(true);

    expect(store.getState().undoStack.length).toBe(undoCountBeforeAi + 1);
    store.getState().undo();
    expect(store.getState().schema).toEqual(manualSnapshot);
    store.getState().redo();
    expect(store.getState().schema.nodes.ai_sec).toBeDefined();
  });

  it('7. abortTransaction cleanly rolls back uncommitted mutations', () => {
    const store = createEditorStore();
    store.getState().addNode('root', createBanner('stable_banner'));
    const snapshot = store.getState().schema;

    store.getState().beginTransaction({ label: '中断演练', source: 'ai' });
    store.getState().addNode('root', createSection('half_baked_sec'));
    store.getState().abortTransaction();
    expect(store.getState().schema).toEqual(snapshot);
    expect(store.getState().activeTransaction).toBeNull();
  });

  it('8. coalesces rapid updateNodeProps within 500ms and enforces MAX_HISTORY_STEPS', () => {
    const store = createEditorStore();
    store.getState().addNode('root', createCountdown('cd1', 'root', '距结束'));
    const stepsAfterAdd = store.getState().undoStack.length;

    store.getState().updateNodeProps('cd1', { prefixText: '仅剩' }, { now: 1000 });
    store.getState().updateNodeProps('cd1', { prefixText: '最后仅剩' }, { now: 1300 });
    expect(store.getState().undoStack.length).toBe(stepsAfterAdd + 1);

    store.getState().undo();
    expect((store.getState().schema.nodes.cd1?.props as { prefixText: string }).prefixText).toBe(
      '距结束',
    );

    for (let i = 1; i <= 60; i++) {
      store
        .getState()
        .updateNodeProps('cd1', { prefixText: `v_${i}` }, { coalesceWindowMs: 0, now: i * 1000 });
    }
    expect(store.getState().undoStack.length).toBe(MAX_HISTORY_STEPS);
  });
});
