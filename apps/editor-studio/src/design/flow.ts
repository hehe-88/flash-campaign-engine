import {
  replacementForGap,
  replacementForTask,
  type ComponentTask,
  type DesignContract,
  type PageData,
} from '@flash/schema-protocol';
import type { EditorStoreState } from '../store/editor-store.js';

export function insertDesignDraft(store: EditorStoreState, draft: PageData) {
  if (store.activeTransaction) throw new Error('请先完成当前编辑操作');
  store.beginTransaction({ label: '导入设计稿', source: 'ai' });
  try {
    const root = draft.nodes[draft.rootId]!;
    if (root.type !== 'PageRoot') throw new Error('无效的页面根节点');
    if (
      !store.applyAiCommand({
        op: 'page_init',
        title: String(root.props.title),
        backgroundColor: '#ffffff',
      })
    )
      throw new Error('无法初始化设计稿');
    function insert(id: string, parentId: string) {
      const n = draft.nodes[id]!;
      if (!store.addNode(parentId, { ...n, childrenIds: [] })) throw new Error('无法添加图层 ' + id);
      for (const child of n.childrenIds) insert(child, n.id);
    }
    for (const id of root.childrenIds) insert(id, store.schema.rootId);
    store.commitTransaction();
  } catch (err) {
    store.abortTransaction();
    throw err;
  }
}

export function fillDesignGap(store: EditorStoreState, id: string, catalog: DesignContract[]) {
  const node = store.schema.nodes[id];
  if (!node || node.type !== 'DesignGap' || !node.parentId || store.activeTransaction) return false;
  const next = replacementForGap(node, catalog);
  if (!next) return false;
  const index = store.schema.nodes[node.parentId]?.childrenIds.indexOf(id);
  if (index === undefined || index < 0) return false;
  store.beginTransaction({ label: '补全 ' + id, source: 'ai' });
  try {
    if (!store.removeNode(id) || !store.addNode(node.parentId, next, index))
      throw new Error('补全区域失败');
    store.commitTransaction();
    store.selectNode(id);
    return true;
  } catch (err) {
    store.abortTransaction();
    throw err;
  }
}

function collectLiveSubtreeTexts(schema: PageData, nodeId: string): string[] {
  const out: string[] = [];
  const visited = new Set<string>();
  function walk(id: string) {
    if (visited.has(id)) return;
    visited.add(id);
    const n = schema.nodes[id];
    if (!n) return;
    if (n.type === 'DesignText' && typeof n.props.text === 'string') {
      out.push(n.props.text);
    }
    for (const cid of n.childrenIds) walk(cid);
  }
  walk(nodeId);
  return out;
}

/**
 * 在画布中原地把一个或多个已识别组件节点替换为已发布的真实 React 物料组件。
 * 自动读取当前画布子树里的最新文案（保留运营已修改的内容），整体包在单个原子事务中支持一键撤销。
 */
export function replaceNodesWithContract(
  store: EditorStoreState,
  targets: Array<{ canvasNodeId: string; task: ComponentTask }>,
  contract: DesignContract,
  isDraft = false,
): number {
  if (!targets.length || store.activeTransaction) return 0;
  const validTargets = targets.filter(({ canvasNodeId }) => {
    const n = store.schema.nodes[canvasNodeId];
    return Boolean(n && n.parentId);
  });
  if (!validTargets.length) return 0;

  store.beginTransaction({
    label: isDraft
      ? `加载本地草稿 ${contract.title} (@dev)`
      : `替换为 ${contract.title} (v${contract.version})`,
    source: 'ai',
  });
  let replaced = 0;
  try {
    for (const { canvasNodeId, task } of validTargets) {
      const currentNode = store.schema.nodes[canvasNodeId];
      if (!currentNode || !currentNode.parentId) continue;
      const parent = store.schema.nodes[currentNode.parentId];
      const index = parent?.childrenIds.indexOf(canvasNodeId);
      if (index === undefined || index < 0) continue;
      const liveTexts = collectLiveSubtreeTexts(store.schema, canvasNodeId);
      const effectiveTask: ComponentTask =
        liveTexts.length > 0 ? { ...task, texts: liveTexts } : task;
      const baseNext = replacementForTask(currentNode, effectiveTask, contract, isDraft);
      // Preserve any prop values already configured when upgrading @dev -> @vN.
      const existingProps =
        currentNode.type.startsWith('design.') && currentNode.props
          ? (currentNode.props as Record<string, unknown>)
          : null;
      const mergedProps = existingProps
        ? Object.fromEntries(
            contract.fields.map((f) => {
              const prev = existingProps[f.key];
              const matchesType =
                (f.type === 'number' && typeof prev === 'number') ||
                (f.type === 'boolean' && typeof prev === 'boolean') ||
                (f.type === 'list' && Array.isArray(prev)) ||
                ((f.type === 'text' || f.type === 'image' || !f.type) && typeof prev === 'string');
              return [
                f.key,
                matchesType ? prev : (baseNext.props as Record<string, unknown>)[f.key],
              ];
            }),
          )
        : baseNext.props;
      const nextNode = { ...baseNext, props: mergedProps };
      if (!store.removeNode(canvasNodeId) || !store.addNode(currentNode.parentId, nextNode, index))
        throw new Error(`替换节点 ${canvasNodeId} 失败`);
      replaced++;
    }
    store.commitTransaction();
    if (validTargets[0]) store.selectNode(validTargets[0].canvasNodeId);
    return replaced;
  } catch (err) {
    store.abortTransaction();
    throw err;
  }
}
