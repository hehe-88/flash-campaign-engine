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

  it('preserves helpText and supports immutable versioned upgrades for both published and builtin components', async () => {
    const { resolveBaseComponentContext } = await import('../design/coding-agent.service.js');

    // 1. 改造已发布老组件 design.Layerb851b89b273b@1 -> 自动读取源码、合并字段并升级 version: 2
    const pubCtx = resolveBaseComponentContext('design.Layerb851b89b273b@1');
    expect(pubCtx?.kind).toBe('published');
    expect(pubCtx?.nextVersion).toBe(2);
    expect(pubCtx?.sourceCode).toContain('function Component');

    const pubContract = buildContractFromTask({
      fileKey: 'promo',
      nodeId: 'n1',
      matchKey: 'example-disclosure-row',
      name: '带角标展开栏',
      action: 'modify_existing',
      baseMaterialType: 'design.Layerb851b89b273b@1',
      modifications: [
        {
          id: 'm1',
          kind: 'add_prop',
          targetProp: 'badgeText',
          label: '角标文案',
          propType: 'text',
          sample: '新功能',
          description: '在标题右侧增加可选角标',
          breaking: false,
        },
      ],
      texts: ['需要带什么？', '新功能'],
      properties: {},
      requirement: '保留原有展开交互并新增角标',
      layers: [],
    });
    expect(pubContract.key).toBe('Layerb851b89b273b');
    expect(pubContract.version).toBe(2);
    expect(pubContract.fields.map((f) => f.key)).toEqual(['text1', 'text2', 'badgeText']);
    expect(pubContract.fields[2]?.helpText).toContain('可选角标');

    // 2. 改造内置标准组件 Countdown -> 自动读取 CountdownMaterial.tsx 参考源码并衍生新组件（不覆盖内置文件）
    const builtinCtx = resolveBaseComponentContext('Countdown');
    expect(builtinCtx?.kind).toBe('builtin');
    expect(builtinCtx?.sourceCode).toContain('CountdownMaterial');

    const builtinContract = buildContractFromTask({
      fileKey: 'promo',
      nodeId: 'n2',
      matchKey: 'promo:countdown',
      name: '大促带角标倒计时',
      componentName: 'PromoCountdown',
      action: 'modify_existing',
      baseMaterialType: 'Countdown',
      modifications: [
        {
          id: 'm2',
          kind: 'add_prop',
          targetProp: 'badgeText',
          label: '活动角标',
          propType: 'text',
          sample: '限时特惠',
          description: '展示在倒计时右侧的促销标签',
          breaking: false,
        },
      ],
      texts: ['距秒杀结束', '限时特惠'],
      properties: {},
      requirement: '基于 Countdown 扩展角标展示',
      layers: [],
    });
    expect(builtinContract.key).toBe('PromoCountdown');
    expect(builtinContract.version).toBe(1);
    expect(builtinContract.fields.some((f) => f.key === 'prefixText')).toBe(true);
    expect(builtinContract.fields.some((f) => f.key === 'badgeText')).toBe(true);
  });
});
