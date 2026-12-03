import { ComponentNodeSchema } from '@flash/schema-protocol';
import { type EditorStoreState, createInitialPage } from '../store/editor-store.js';

export type AiStreamChunk =
  | {
      type: 'page_init';
      title: string;
      backgroundColor?: string;
    }
  | {
      type: 'append_node';
      parentId: string;
      node: unknown;
    }
  | {
      type: 'done';
      totalNodes: number;
    };

/**
 * AI 流式生成状态机解析器（核心壁垒模块 1.4）：
 * 接收后端返回的 NDJSON（Newline-Delimited JSON）字节流，处理 TCP 粘包/半包切行，
 * 每收到一个节点立即通过 `ComponentNodeSchema.safeParse` 做运行时强校验，合法节点实时渐进渲染上画布！
 */
export async function streamAiCampaignIntoStore(options: {
  apiBase: string;
  prompt: string;
  store: { getState: () => EditorStoreState };
  onProgress?: (msg: string) => void;
}): Promise<{ addedCount: number }> {
  const res = await fetch(`${options.apiBase}/ai/generate-stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: options.prompt }),
  });

  if (!res.ok || !res.body) {
    throw new Error(`AI stream failed with HTTP ${res.status}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let addedCount = 0;

  const processLine = (rawLine: string) => {
    const trimmed = rawLine.trim();
    if (!trimmed) return;
    const line = trimmed.startsWith('data:') ? trimmed.slice(5).trim() : trimmed;
    if (!line || line === '[DONE]') return;

    let parsed: AiStreamChunk;
    try {
      parsed = JSON.parse(line) as AiStreamChunk;
    } catch {
      return;
    }

    if (parsed.type === 'page_init') {
      const freshPage = createInitialPage(parsed.title);
      if (parsed.backgroundColor && freshPage.nodes.root) {
        freshPage.nodes.root.props = {
          ...freshPage.nodes.root.props,
          backgroundColor: parsed.backgroundColor,
        };
      }
      options.store.getState().loadSchema(freshPage);
      options.onProgress?.(`已初始化会场：「${parsed.title}」`);
      return;
    }

    if (parsed.type === 'append_node') {
      const validated = ComponentNodeSchema.safeParse(parsed.node);
      if (validated.success && validated.data.type !== 'PageRoot') {
        options.store.getState().addNode(parsed.parentId || 'root', validated.data);
        addedCount += 1;
        options.onProgress?.(`实时校验通过并挂载第 ${addedCount} 个组件 (${validated.data.type})`);
      }
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let newlineIdx = buffer.indexOf('\n');
    while (newlineIdx !== -1) {
      const line = buffer.slice(0, newlineIdx);
      buffer = buffer.slice(newlineIdx + 1);
      processLine(line);
      newlineIdx = buffer.indexOf('\n');
    }
  }

  if (buffer.trim().length > 0) {
    processLine(buffer);
  }

  return { addedCount };
}
