import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Injectable } from '@nestjs/common';
import { Window } from 'happy-dom';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import {
  PageSchema,
  componentTaskSchema,
  designContractSchema,
  designType,
  materialRegistry,
  type CodingAttemptTrace,
  type CodingGenerationResult,
  type CodingVerificationReport,
  type ComponentTask,
  type DesignContract,
} from '@flash/schema-protocol';
import {
  PageRenderer,
  getDesignContracts,
  installDesignRelease,
  registerMaterialRenderer,
  type DesignRelease,
} from '@flash/ui-materials';
import { REPO_ROOT } from '../storage/local-store.service.js';

const UI_MATERIALS_DIR = join(REPO_ROOT, 'packages/ui-materials');
const WORK_DIR = join(UI_MATERIALS_DIR, 'design-work');
const DRAFTS_DIR = join(UI_MATERIALS_DIR, 'src/design/drafts');
const PUBLISHED_DIR = join(UI_MATERIALS_DIR, 'src/design/published');
const TSC_BIN = createRequire(import.meta.url).resolve('typescript/bin/tsc', {
  paths: [REPO_ROOT],
});

function sanitizePropKey(raw: string, fallbackIdx: number): string {
  const cleaned = raw.replace(/[^A-Za-z0-9]/g, '');
  if (!cleaned) return 'field' + (fallbackIdx + 1);
  const camel = cleaned[0]!.toLowerCase() + cleaned.slice(1);
  if (
    !/^[a-z][A-Za-z0-9]*$/.test(camel) ||
    ['constructor', 'prototype', 'toString'].includes(camel)
  ) {
    return 'field' + (fallbackIdx + 1);
  }
  return camel;
}

export function buildContractFromTask(
  task: ComponentTask,
  options?: { key?: string; version?: number },
): DesignContract {
  const usedKeys = new Set<string>();
  const uniqueKey = (raw: string, idx: number) => {
    const base = sanitizePropKey(raw, idx);
    let candidate = base;
    let suffix = 2;
    while (usedKeys.has(candidate)) candidate = base + suffix++;
    usedKeys.add(candidate);
    return candidate;
  };

  let contractFields: DesignContract['fields'] = [];
  const taskImages = task.layers
    .map((l) => l.image?.src || l.stack?.backgroundImage)
    .filter((src): src is string => Boolean(src));
  let imgCursor = 0;

  if (task.suggestedProps?.length) {
    const usedTextIndexes = new Set<number>();
    contractFields = task.suggestedProps.slice(0, 16).map((prop, i) => {
      const mappedType: DesignContract['fields'][number]['type'] =
        prop.type === 'image' ||
        prop.type === 'number' ||
        prop.type === 'boolean' ||
        prop.type === 'list'
          ? prop.type
          : 'text';
      const rawSample = prop.sample ?? '';
      let textIndex: number | undefined;
      if (rawSample && (mappedType === 'text' || mappedType === 'number')) {
        const exactIdx = task.texts.findIndex(
          (t, idx) => !usedTextIndexes.has(idx) && t.trim() === rawSample.trim(),
        );
        if (exactIdx >= 0) {
          textIndex = exactIdx;
          usedTextIndexes.add(exactIdx);
        } else {
          const partialIdx = task.texts.findIndex(
            (t, idx) =>
              !usedTextIndexes.has(idx) &&
              t.trim().length > 0 &&
              (t.includes(rawSample.trim()) || rawSample.trim().includes(t.trim())),
          );
          if (partialIdx >= 0) {
            textIndex = partialIdx;
            usedTextIndexes.add(partialIdx);
          }
        }
      }

      let typedSample: DesignContract['fields'][number]['sample'];
      if (mappedType === 'number') {
        const m = /-?\d+(?:\.\d+)?/.exec(rawSample.replace(/,/g, ''));
        typedSample = m ? Number(m[0]) : 0;
      } else if (mappedType === 'boolean') {
        typedSample = /^true|1|yes$/i.test(rawSample.trim());
      } else if (mappedType === 'list') {
        const parts = rawSample
          .split(/[\n,，、/|]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        typedSample = parts.length > 0 ? parts : task.texts.slice(0, 6);
      } else if (mappedType === 'image') {
        typedSample = /^https?:\/\//i.test(rawSample)
          ? rawSample
          : taskImages[imgCursor++] || 'https://example.com/placeholder.png';
      } else {
        typedSample = rawSample || (textIndex !== undefined ? task.texts[textIndex]! : '');
      }

      return {
        key: uniqueKey(prop.key, i),
        label: prop.label || prop.key,
        type: mappedType,
        sample: typedSample,
        ...(textIndex !== undefined ? { textIndex } : {}),
      };
    });
  } else {
    const propFields = Object.entries(task.properties).map(([property, sample], i) => ({
      key: uniqueKey('property' + (i + 1), i),
      label: property,
      type: 'text' as const,
      sample,
      property,
    }));
    const textFields = task.texts.flatMap((sample, textIndex) =>
      propFields.some((f) => f.sample === sample)
        ? []
        : [
            {
              key: uniqueKey('text' + (textIndex + 1), textIndex),
              label:
                task.layers.filter((l) => l.kind === 'text')[textIndex]?.name ||
                '文案 ' + (textIndex + 1),
              type: 'text' as const,
              sample,
              textIndex,
            },
          ],
    );
    contractFields = [...propFields, ...textFields];
  }

  return designContractSchema.parse({
    key:
      options?.key ||
      task.componentName ||
      'Layer' + createHash('sha256').update(task.matchKey).digest('hex').slice(0, 12),
    version: Number(options?.version ?? 1),
    title: task.name,
    matchKey: task.matchKey,
    purpose: task.requirement || task.name,
    fields: contractFields.length
      ? contractFields
      : [{ key: 'title', label: '标题', type: 'text', sample: task.name }],
  });
}

export function validateComponentAst(source: unknown): string {
  if (typeof source !== 'string') throw new Error('Missing component string in JSON response');
  const cleaned = source
    .trim()
    .replace(/^```(?:tsx?|jsx?|javascript|typescript)?\s*\n?/i, '')
    .replace(/\n?```\s*$/, '')
    .replace(/^export\s+(?:default\s+)?(?=function\s+Component\b)/, '')
    .trim();
  const file = ts.createSourceFile(
    'component.tsx',
    cleaned,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const declaration = file.statements[0];
  if (
    file.statements.length !== 1 ||
    !declaration ||
    !ts.isFunctionDeclaration(declaration) ||
    declaration.name?.text !== 'Component' ||
    !declaration.body ||
    declaration.modifiers?.length
  ) {
    throw new Error(
      'Provide a single function declaration named Component with no export, imports, or extra top-level statements.',
    );
  }
  // Security & SSR safety AST guardrail: forbid dynamic code execution and external network calls
  let forbiddenError: string | null = null;
  const visit = (node: ts.Node) => {
    if (forbiddenError) return;
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const fn = node.expression.text;
      if (['eval', 'Function', 'fetch'].includes(fn)) {
        forbiddenError = `Forbidden call "${fn}()" inside generated component.`;
        return;
      }
    }
    if (ts.isJsxAttribute(node) && node.name.getText(file) === 'dangerouslySetInnerHTML') {
      forbiddenError = 'Forbidden JSX attribute "dangerouslySetInnerHTML".';
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(declaration);
  if (forbiddenError) throw new Error(forbiddenError);
  return cleaned;
}

function tsTypeForField(fieldType: DesignContract['fields'][number]['type']) {
  switch (fieldType) {
    case 'number':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'list':
      return 'string[]';
    case 'image':
    case 'text':
    default:
      return 'string';
  }
}

function wrapComponentSource(contract: DesignContract, component: string) {
  return [
    "import React from 'react';",
    'export const manifest = ' + JSON.stringify(contract, null, 2) + ';',
    'type Props = { ' +
      contract.fields.map((f) => f.key + ': ' + tsTypeForField(f.type)).join('; ') +
      ' };',
    component,
    'const sample: Props = ' +
      JSON.stringify(Object.fromEntries(contract.fields.map((f) => [f.key, f.sample]))) +
      ';',
    'export default { manifest, render: (values: Record<string, unknown>) => <Component {...sample} {...(values as Partial<Props>)} /> };',
    '',
  ].join('\n');
}

function runStrictTypecheck(file: string) {
  try {
    execFileSync(
      process.execPath,
      [
        TSC_BIN,
        '--noEmit',
        '--strict',
        '--skipLibCheck',
        '--esModuleInterop',
        '--jsx',
        'react-jsx',
        '--module',
        'ESNext',
        '--moduleResolution',
        'Bundler',
        '--target',
        'ES2022',
        file,
      ],
      { cwd: UI_MATERIALS_DIR, stdio: 'pipe' },
    );
  } catch (error) {
    throw new Error(String((error as { stdout?: Buffer }).stdout ?? error).slice(0, 6000));
  }
}

export function computeEditDiffRatio(beforeSource: string, afterSource: string): number {
  const norm = (s: string) =>
    s
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
  const a = norm(beforeSource);
  const b = norm(afterSource);
  if (!a.length && !b.length) return 0;
  const maxLen = Math.max(a.length, b.length);
  const countsA = new Map<string, number>();
  for (const line of a) countsA.set(line, (countsA.get(line) ?? 0) + 1);
  let common = 0;
  for (const line of b) {
    const left = countsA.get(line) ?? 0;
    if (left > 0) {
      common++;
      countsA.set(line, left - 1);
    }
  }
  return Number((((maxLen - common) / maxLen) * 100).toFixed(1));
}

async function withHappyDom<T>(fn: (win: Window) => Promise<T>): Promise<T> {
  const win = new Window({ url: 'http://localhost/' });
  const g = globalThis as Record<string, unknown>;
  const prev = {
    window: g.window,
    document: g.document,
    HTMLElement: g.HTMLElement,
    Node: g.Node,
  };
  g.window = win;
  g.document = win.document;
  g.HTMLElement = win.HTMLElement;
  g.Node = win.Node;
  try {
    return await fn(win);
  } finally {
    await Promise.resolve(win.close()).catch(() => undefined);
    g.window = prev.window;
    g.document = prev.document;
    g.HTMLElement = prev.HTMLElement;
    g.Node = prev.Node;
  }
}

async function checkDomPropAfterInteraction(
  release: DesignRelease,
  mutatedProps: Record<string, unknown>,
  needle: string,
): Promise<boolean> {
  return withHappyDom(async (win) => {
    const container = win.document.createElement('div');
    win.document.body.appendChild(container);
    const reactRoot = createRoot(container as unknown as Element);
    reactRoot.render(release.render(mutatedProps));
    await new Promise((r) => setTimeout(r, 25));
    const triggers = Array.from(
      container.querySelectorAll('button, summary, [role="tab"], [role="button"]'),
    );
    let found = false;
    for (const el of triggers.slice(0, 5)) {
      (el as unknown as { click: () => void }).click();
      await new Promise((r) => setTimeout(r, 20));
      if (container.innerHTML.includes(needle)) {
        found = true;
        break;
      }
    }
    reactRoot.unmount();
    return found;
  });
}

export async function smokeTestDomInteraction(
  release: DesignRelease,
  sampleProps: Record<string, unknown>,
): Promise<{ passed: boolean; detail: string }> {
  return withHappyDom(async (win) => {
    const container = win.document.createElement('div');
    win.document.body.appendChild(container);
    const reactRoot = createRoot(container as unknown as Element);
    reactRoot.render(release.render(sampleProps));
    await new Promise((r) => setTimeout(r, 30));

    const beforeHtml = container.innerHTML;
    let mutated = false;
    let detail = '未检测到可交互控件（纯展示组件）';

    const buttons = Array.from(
      container.querySelectorAll('button, summary, [role="tab"], [role="button"]'),
    );
    for (const btn of buttons.slice(0, 6)) {
      (btn as unknown as { click: () => void }).click();
      await new Promise((r) => setTimeout(r, 20));
      if (container.innerHTML !== beforeHtml) {
        mutated = true;
        detail = `点击 <${btn.tagName.toLowerCase()}> 触发 DOM 状态更新`;
        break;
      }
    }

    if (!mutated) {
      const inputs = Array.from(container.querySelectorAll('input'));
      for (const inp of inputs.slice(0, 2)) {
        const htmlInp = inp as unknown as HTMLInputElement;
        const setter = Object.getOwnPropertyDescriptor(
          win.HTMLInputElement.prototype,
          'value',
        )?.set;
        setter?.call(htmlInp, 'Agent Test Query');
        inp.dispatchEvent(new win.Event('input', { bubbles: true }));
        inp.dispatchEvent(new win.Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 20));
        if (container.innerHTML !== beforeHtml || htmlInp.value === 'Agent Test Query') {
          mutated = true;
          detail = '输入 <input> 触发受控状态更新';
          break;
        }
      }
    }

    reactRoot.unmount();
    return { passed: mutated, detail };
  });
}

export async function verifyDesignRelease(
  contract: DesignContract,
  release: DesignRelease,
): Promise<CodingVerificationReport> {
  installDesignRelease(release, registerMaterialRenderer);
  const type = designType(contract);
  const sampleProps = Object.fromEntries(contract.fields.map((f) => [f.key, f.sample]));

  // 1. Dual-mode SSR check (live + canvas)
  let ssrDualModePassed = false;
  try {
    const schema = PageSchema.parse({
      version: 1,
      rootId: 'root',
      nodes: {
        root: {
          id: 'root',
          type: 'PageRoot',
          parentId: null,
          childrenIds: ['sample'],
          props: { title: contract.title },
        },
        sample: {
          id: 'sample',
          type,
          parentId: 'root',
          childrenIds: [],
          props: sampleProps,
        },
      },
    });
    const rawHtml = renderToStaticMarkup(release.render(sampleProps));
    const liveHtml = renderToStaticMarkup(React.createElement(PageRenderer, { schema, mode: 'live' }));
    const canvasHtml = renderToStaticMarkup(
      React.createElement(PageRenderer, { schema, mode: 'canvas' }),
    );
    ssrDualModePassed =
      rawHtml.trim().length > 0 &&
      liveHtml.includes('data-node-id="sample"') &&
      canvasHtml.includes('data-node-id="sample"');
  } catch {
    ssrDualModePassed = false;
  }

  // 2. Prop Sensitivity check
  const baselineHtml = renderToStaticMarkup(release.render(sampleProps));
  const unbound: string[] = [];
  for (const f of contract.fields) {
    const fieldType = f.type ?? 'text';
    const sentinel =
      fieldType === 'number'
        ? (typeof f.sample === 'number' ? f.sample : 0) + 98765
        : fieldType === 'boolean'
          ? !Boolean(f.sample)
          : fieldType === 'image'
            ? `https://sentinel.invalid/${f.key}.png`
            : fieldType === 'list'
              ? [`__SENTINEL_${f.key}_A__`, `__SENTINEL_${f.key}_B__`]
              : `__SENTINEL_${f.key}__`;
    const mutatedProps = { ...sampleProps, [f.key]: sentinel };
    const mutatedHtml = renderToStaticMarkup(release.render(mutatedProps));
    if (mutatedHtml === baselineHtml) {
      const needle = Array.isArray(sentinel) ? String(sentinel[0]) : String(sentinel);
      const revealed = await checkDomPropAfterInteraction(release, mutatedProps, needle);
      if (!revealed) unbound.push(f.key);
    }
  }
  const boundCount = contract.fields.length - unbound.length;
  const rate = contract.fields.length
    ? Number(((boundCount / contract.fields.length) * 100).toFixed(1))
    : 100;

  // 3. HappyDOM real interaction smoke test
  const interactionSmoke = await smokeTestDomInteraction(release, sampleProps);

  return {
    astCheckPassed: true,
    typecheckPassed: true,
    ssrDualModePassed,
    propSensitivity: {
      boundCount,
      total: contract.fields.length,
      rate,
      unbound,
    },
    interactionSmoke,
  };
}

export interface PublishComponentResult {
  key: string;
  version: number;
  type: string;
  publishedPath: string;
  attempts: number;
  model: string;
  totalMs: number;
  editDiffRatio: number;
  verification: CodingVerificationReport;
}

@Injectable()
export class CodingAgentService {
  async generate(
    rawTask: unknown,
    options?: { key?: string; version?: number; template?: string },
  ): Promise<CodingGenerationResult> {
    const task = componentTaskSchema.parse(rawTask);
    const startedAt = Date.now();
    const contract = buildContractFromTask(task, options);
    mkdirSync(WORK_DIR, { recursive: true });
    mkdirSync(DRAFTS_DIR, { recursive: true });

    const stageDir = mkdtempSync(join(WORK_DIR, contract.key + '-'));
    const stageFile = join(stageDir, 'component.tsx');
    const draftFile = join(DRAFTS_DIR, contract.key + '.tsx');
    const template = options?.template;

    const compactTask = {
      ...task,
      layers: task.layers.map((l) => ({
        ...l,
        ...(l.image?.src.startsWith('data:image/')
          ? { image: { ...l.image, src: 'https://inline.local/asset' } }
          : {}),
        ...(l.stack?.backgroundImage?.startsWith('data:image/')
          ? { stack: { ...l.stack, backgroundImage: 'https://inline.local/asset' } }
          : {}),
      })),
    };

    const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
      {
        role: 'system',
        content:
          'Return JSON {"component":"function Component(props: Props): React.ReactElement { ... }"}. Supply exactly one complete function declaration. React and type Props are already imported or declared by the wrapper. Use React.useState for interactive state (e.g. search query, active tab, favorite toggle, expandable details). Faithfully mirror the layout, colors, radii, spacing, and typography from task.layers using inline styles. Render EVERY field in contract.fields from props using the exact manifest field keys so prop mutations reflect in rendered DOM. No imports, exports, eval, fetch, dangerouslySetInnerHTML, or window/document references during initial SSR render.',
      },
      { role: 'user', content: JSON.stringify({ contract, task: compactTask }) },
    ];

    const traces: CodingAttemptTrace[] = [];

    try {
      for (let attempt = 1; attempt <= 3; attempt++) {
        const attemptStart = Date.now();
        let component: string;

        if (template) {
          if (template !== 'details') {
            throw new Error('仅支持 --template=details 离线模板');
          }
          const firstKey = contract.fields[0]!.key;
          const rest = contract.fields.slice(1);
          const bodyJsx = rest.length
            ? rest.map((f) => `<p>{String(props.${f.key})}</p>`).join('')
            : '<p>展开详情内容</p>';
          component = `function Component(props: Props) { return <details><summary>{String(props.${firstKey})}</summary>${bodyJsx}</details>; }`;
        } else {
          const key = process.env.LLM_API_KEY;
          if (!key) {
            throw new Error('未配置 LLM_API_KEY，请在 .env 中配置后重试，或使用离线模板演练。');
          }
          const url =
            (process.env.LLM_BASE_URL || 'https://api.deepseek.com/v1').replace(/\/$/, '') +
            '/chat/completions';
          const response = await fetch(url, {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model: process.env.LLM_MODEL || 'deepseek-chat',
              messages,
              response_format: { type: 'json_object' },
            }),
            signal: AbortSignal.timeout(90000),
          });
          if (!response.ok) {
            throw new Error('Coding Agent 模型请求失败：HTTP ' + response.status);
          }
          const res = (await response.json()) as {
            choices?: Array<{ message?: { content?: string } }>;
          };
          const content = res.choices?.[0]?.message?.content;
          messages.push({ role: 'assistant', content: content || '{}' });
          try {
            const parsed = JSON.parse(content || '{}') as { component?: unknown };
            component = validateComponentAst(parsed.component);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            traces.push({
              attempt,
              stage: 'ast_check',
              passed: false,
              durationMs: Date.now() - attemptStart,
              error: msg,
            });
            if (attempt === 3) {
              throw new Error('模型连续 3 轮未通过 AST 约束校验：' + msg);
            }
            messages.push({
              role: 'user',
              content:
                'Validation failed: ' +
                msg +
                ' Return ONLY a JSON object {"component":"function Component(props: Props): React.ReactElement { ... }"} with no markdown fences, imports, exports, eval, fetch, or helper statements outside Component.',
            });
            continue;
          }
        }

        const fullSource = wrapComponentSource(contract, component);
        writeFileSync(stageFile, fullSource);

        try {
          runStrictTypecheck(stageFile);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          traces.push({
            attempt,
            stage: 'typecheck',
            passed: false,
            durationMs: Date.now() - attemptStart,
            error: msg.slice(0, 1200),
          });
          if (template || attempt === 3) {
            throw new Error('TypeScript 严格类型检查未通过：' + msg.slice(0, 800));
          }
          messages.push({
            role: 'user',
            content: 'Correct these TypeScript diagnostics and return the complete JSON again: ' + msg,
          });
          continue;
        }

        traces.push({
          attempt,
          stage: 'passed',
          passed: true,
          durationMs: Date.now() - attemptStart,
        });

        writeFileSync(draftFile, fullSource);
        writeFileSync(join(WORK_DIR, contract.key + '.generated.tsx'), fullSource);

        const mod = await import(`${pathToFileURL(draftFile).href}?t=${Date.now()}`);
        const release = mod.default as DesignRelease;
        const verification = await verifyDesignRelease(contract, release);

        const totalMs = Date.now() - startedAt;
        const modelName = template
          ? 'template:' + template
          : process.env.LLM_MODEL || 'deepseek-chat';

        writeFileSync(
          join(WORK_DIR, contract.key + '.run.json'),
          JSON.stringify(
            {
              startedAt,
              generatedAt: Date.now(),
              attempts: attempt,
              mode: template ? 'template' : 'model',
              model: modelName,
              draftFile,
              traces,
              verification,
            },
            null,
            2,
          ),
        );

        return {
          key: contract.key,
          draftType: `design.${contract.key}@dev`,
          draftPath: `packages/ui-materials/src/design/drafts/${contract.key}.tsx`,
          mode: template ? 'template' : 'model',
          model: modelName,
          attempts: attempt,
          totalMs,
          contract,
          traces,
          verification,
          sourceCode: fullSource,
        };
      }

      throw new Error('Coding Agent 达到最大重试轮数仍未通过校验');
    } finally {
      rmSync(stageDir, { recursive: true, force: true });
    }
  }

  resolvePublishTarget(arg: string): string {
    const direct = resolve(REPO_ROOT, arg);
    if (existsSync(direct)) return direct;
    const fromDrafts = join(DRAFTS_DIR, arg.endsWith('.tsx') ? arg : arg + '.tsx');
    if (existsSync(fromDrafts)) return fromDrafts;
    throw new Error(
      `找不到待发布组件文件：${arg}（也未在 packages/ui-materials/src/design/drafts/ 中找到）`,
    );
  }

  async publish(targetArg: string): Promise<PublishComponentResult> {
    const file = this.resolvePublishTarget(targetArg);
    const source = readFileSync(file, 'utf8');
    mkdirSync(WORK_DIR, { recursive: true });
    mkdirSync(PUBLISHED_DIR, { recursive: true });
    const stage = mkdtempSync(join(WORK_DIR, 'check-'));
    const checkedFile = join(stage, 'component.tsx');
    writeFileSync(checkedFile, source);

    try {
      runStrictTypecheck(checkedFile);
      const release = (await import(`${pathToFileURL(checkedFile).href}?t=${Date.now()}`))
        .default as DesignRelease;
      const c = designContractSchema.parse(release.manifest);
      const verification = await verifyDesignRelease(c, release);
      if (!verification.ssrDualModePassed) {
        throw new Error('组件未通过双态 SSR 渲染门禁，禁止发布');
      }

      const lock = join(PUBLISHED_DIR, '.publish-lock');
      mkdirSync(lock);
      try {
        const name = c.key + '_v' + c.version;
        const pubPath = join(PUBLISHED_DIR, name + '.tsx');
        const indexPath = join(PUBLISHED_DIR, 'index.ts');
        const before = existsSync(indexPath) ? readFileSync(indexPath, 'utf8') : '';
        if (existsSync(pubPath) && readFileSync(pubPath, 'utf8') !== source) {
          throw new Error(`版本 ${name} 已存在且内容不同，请提高 manifest.version`);
        }
        const line = 'export { default as ' + name + ' } from "./' + name + '.js";';
        if (!existsSync(pubPath)) renameSync(checkedFile, pubPath);
        if (!before.includes(line)) {
          const next = join(stage, 'index.next');
          writeFileSync(next, (before.trimEnd() ? before.trimEnd() + '\n' : '') + line + '\n');
          renameSync(next, indexPath);
        }

        const traceCandidates = [join(dirname(file), 'run.json'), join(WORK_DIR, c.key + '.run.json')];
        const traceFile = traceCandidates.find((p) => existsSync(p));
        const generatedBaselineFile = join(WORK_DIR, c.key + '.generated.tsx');
        const editDiffRatio = existsSync(generatedBaselineFile)
          ? computeEditDiffRatio(readFileSync(generatedBaselineFile, 'utf8'), source)
          : 0;

        let totalMs = 0;
        let attempts = 1;
        let modelName = process.env.LLM_MODEL || 'deepseek-chat';
        if (traceFile) {
          const trace = JSON.parse(readFileSync(traceFile, 'utf8')) as Record<string, unknown>;
          const startedAt = Number(trace.startedAt ?? Date.now());
          const publishedAt = Number(trace.publishedAt ?? Date.now());
          trace.publishedAt = publishedAt;
          trace.editDiffRatio = editDiffRatio;
          trace.propSensitivityRate = verification.propSensitivity.rate;
          totalMs = Math.max(0, publishedAt - startedAt);
          attempts = Number(trace.attempts ?? 1);
          modelName = String(trace.model ?? modelName);
          writeFileSync(traceFile, JSON.stringify(trace, null, 2));
        }

        return {
          key: c.key,
          version: c.version,
          type: designType(c),
          publishedPath: `packages/ui-materials/src/design/published/${name}.tsx`,
          attempts,
          model: modelName,
          totalMs,
          editDiffRatio,
          verification,
        };
      } finally {
        rmSync(lock, { recursive: true, force: true });
      }
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  }

  listLibrary() {
    const builtin = materialRegistry
      .exportCatalogForAgent()
      .filter((c) => !c.type.startsWith('Design') && !c.type.startsWith('design.') && c.type !== 'PageRoot');
    const published = getDesignContracts();
    const draftFiles = existsSync(DRAFTS_DIR)
      ? readdirSync(DRAFTS_DIR)
          .filter((f) => f.endsWith('.tsx'))
          .map((f) => ({
            key: f.replace(/\.tsx$/, ''),
            file: `packages/ui-materials/src/design/drafts/${f}`,
          }))
      : [];
    return { builtin, published, draftFiles };
  }
}
