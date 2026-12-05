import {
  bindDesignFields,
  designDraftType,
  designType,
  type ComponentTask,
  type DesignContract,
  type DesignFrame,
  type DesignLayer,
} from './design.js';
import { ComponentNodeSchema, type ComponentNode } from './materials.js';
import { materialRegistry } from './material-registry.js';
import { PageSchema, type PageData } from './page-schema.js';

export interface SuggestedMaterial {
  type: string;
  props: Record<string, unknown>;
}
export function matchPublished(task: ComponentTask, catalog: DesignContract[]) {
  const byMatchKey = catalog
    .filter((c) => c.matchKey === task.matchKey)
    .sort((a, b) => b.version - a.version)[0];
  if (byMatchKey) return byMatchKey;
  if (task.componentName) {
    return catalog
      .filter((c) => c.key === task.componentName)
      .sort((a, b) => b.version - a.version)[0];
  }
  return undefined;
}
export function replacementForTask(
  node: ComponentNode,
  task: ComponentTask,
  contract: DesignContract,
  isDraft = false,
): ComponentNode {
  return ComponentNodeSchema.parse({
    id: node.id,
    type: isDraft ? designDraftType(contract) : designType(contract),
    parentId: node.parentId,
    childrenIds: [],
    origin: node.origin ?? 'ai',
    props: bindDesignFields(contract, task),
  });
}
export function replacementForGap(
  node: ComponentNode,
  catalog: DesignContract[],
): ComponentNode | undefined {
  if (node.type !== 'DesignGap') return;
  const task = node.props.task as ComponentTask;
  const contract = matchPublished(task, catalog);
  if (contract) return replacementForTask(node, task, contract);
}
export function taskForLayer(
  fileKey: string,
  layer: DesignLayer,
  byId: Map<string, DesignLayer>,
): ComponentTask {
  const layers: DesignLayer[] = [];
  const seen = new Set<string>();
  function collect(l: DesignLayer, depth: number) {
    if (depth > 30 || seen.has(l.id)) throw new Error('设计图层结构无效');
    seen.add(l.id);
    layers.push(l);
    for (const cid of l.children) {
      const child = byId.get(cid);
      if (!child) throw new Error('缺少图层 ' + cid);
      collect(child, depth + 1);
    }
  }
  collect(layer, 0);
  return {
    fileKey,
    nodeId: layer.id,
    matchKey: layer.key || fileKey + ':node:' + layer.id,
    name: layer.name,
    texts: layers.flatMap((l) => (l.text ? [l.text.text] : [])),
    properties: layer.values ?? {},
    requirement: '',
    layers,
  };
}

export function draftFromDesign(
  frame: DesignFrame,
  catalog: DesignContract[],
  suggestions: Record<string, SuggestedMaterial> = {},
): PageData {
  const byId = new Map(frame.layers.map((l) => [l.id, l]));
  if (byId.size !== frame.layers.length) throw new Error('设计图层 ID 重复');
  const root = byId.get(frame.root);
  if (!root) throw new Error('缺少根图层');
  const nodes: PageData['nodes'] = {
    root: {
      id: 'root',
      type: 'PageRoot',
      parentId: null,
      childrenIds: [],
      props: { title: root.name, backgroundColor: '#ffffff' },
    },
  };
  const visited = new Set<string>();
  function add(layer: DesignLayer, parent: ComponentNode, depth: number) {
    if (depth > 30 || visited.has(layer.id)) throw new Error('设计图层结构无效');
    visited.add(layer.id);
    const id = 'fig:' + encodeURIComponent(frame.fileKey) + ':' + encodeURIComponent(layer.id);
    let type: string, props: Record<string, unknown>;
    if (layer.kind === 'text' && layer.text) {
      type = 'DesignText';
      props = layer.text;
    } else if (layer.kind === 'image' && layer.image) {
      type = 'DesignImage';
      props = layer.image;
    } else {
      const task = taskForLayer(frame.fileKey, layer, byId);
      const contract = matchPublished(task, catalog);
      const suggestion = suggestions[layer.id];
      const manifest = suggestion && materialRegistry.get(suggestion.type);
      const checked = manifest?.propsSchema.safeParse(suggestion?.props);
      if (contract) {
        type = designType(contract);
        props = bindDesignFields(contract, task);
      } else if (
        suggestion &&
        manifest &&
        !manifest.isContainer &&
        suggestion.type !== 'DesignGap' &&
        !materialRegistry.getResourceRefFields(manifest.type).length &&
        checked?.success
      ) {
        type = suggestion.type;
        props = checked.data;
      } else if (layer.kind === 'stack' && layer.stack && suggestion?.type !== 'DesignGap') {
        type = 'DesignStack';
        props = layer.stack;
      } else {
        type = 'DesignGap';
        props = { task };
      }
    }
    const node = ComponentNodeSchema.parse({
      id,
      type,
      props,
      origin: 'ai',
      parentId: parent.id,
      childrenIds: [],
    });
    nodes[id] = node;
    parent.childrenIds.push(id);
    if (type === 'DesignStack')
      for (const cid of layer.children) {
        const child = byId.get(cid);
        if (!child) throw new Error('缺少图层 ' + cid);
        add(child, node, depth + 1);
      }
  }
  add(root, nodes.root!, 0);
  return PageSchema.parse({ version: 1, rootId: 'root', nodes });
}
