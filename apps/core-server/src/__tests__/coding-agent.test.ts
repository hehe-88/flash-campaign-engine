import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildContractFromTask, validateComponentAst } from '../design/coding-agent.service.js';
import { LocalStoreService } from '../storage/local-store.service.js';

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('Agent 2 (Coding Agent) AST guardrails & LocalStore', () => {
  it('accepts a clean single Component function declaration and strips code fences', () => {
    const src = validateComponentAst(
      '```tsx\nfunction Component(props: Props) { return <div>{props.title}</div>; }\n```',
    );
    expect(src).toBe('function Component(props: Props) { return <div>{props.title}</div>; }');
  });

  it('rejects imports, extra top-level statements, eval, fetch, and dangerouslySetInnerHTML', () => {
    expect(() =>
      validateComponentAst(
        "import React from 'react';\nfunction Component(props: Props) { return <div />; }",
      ),
    ).toThrow();
    expect(() =>
      validateComponentAst('function Component(props: Props) { eval("1"); return <div />; }'),
    ).toThrow('eval');
    expect(() =>
      validateComponentAst('function Component(props: Props) { fetch("/x"); return <div />; }'),
    ).toThrow('fetch');
    expect(() =>
      validateComponentAst(
        'function Component(props: Props) { return <div dangerouslySetInnerHTML={{ __html: "" }} />; }',
      ),
    ).toThrow('dangerouslySetInnerHTML');
  });

  it('builds strongly-typed DesignContract from Agent 1 component boundary task', () => {
    const contract = buildContractFromTask({
      fileKey: 'demo',
      nodeId: '2:113',
      matchKey: 'demo:node:2:113',
      name: '搜索筛选栏',
      componentName: 'SearchFilterBar',
      texts: ['Where would you like to stay?', 'Filter'],
      properties: {},
      requirement: '支持输入关键词筛选',
      suggestedProps: [
        { key: 'placeholder', label: '搜索提示', type: 'text', sample: 'Where would you like to stay?' },
        { key: 'maxPrice', label: '最高价', type: 'number', sample: '$250' },
        { key: 'tags', label: '标签', type: 'list', sample: 'All, Hotels, Villas' },
      ],
      layers: [],
    });

    expect(contract.key).toBe('SearchFilterBar');
    expect(contract.fields).toEqual([
      {
        key: 'placeholder',
        label: '搜索提示',
        type: 'text',
        sample: 'Where would you like to stay?',
        textIndex: 0,
      },
      { key: 'maxPrice', label: '最高价', type: 'number', sample: 250 },
      { key: 'tags', label: '标签', type: 'list', sample: ['All', 'Hotels', 'Villas'] },
    ]);
  });

  it('persists design sessions and eval runs to local JSON without Docker', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-store-'));
    tempDirs.push(dir);
    const store = new LocalStoreService(dir);

    const created = store.createPage({
      slug: 'demo-stay',
      title: 'Explore stays',
      draftSchema: { version: 1, rootId: 'root', nodes: {} },
    });
    expect(store.getPageBySlug('demo-stay')?.id).toBe(created.id);
    expect(store.listPages()).toHaveLength(1);

    store.createEvalRun({
      suite: 'dual-agent-eval',
      model: 'deepseek-chat',
      overallPass: true,
      passRate: 100,
      totalMs: 1200,
      stages: [],
      diagnosis: null,
    });
    expect(store.listEvalRuns('dual-agent-eval')).toHaveLength(1);
  });
});
