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
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  bundleRemoteMaterial,
  extractComponentFunctionFromSource,
} from '@flash/sandbox-runner';
import {
  LocalMaterialRegistryRepository,
  LocalObjectStorageAdapter,
  MATERIAL_REGISTRY_PORT,
  OBJECT_STORAGE_PORT,
  type IMaterialRegistryRepository,
  type IObjectStorageService,
} from '../ports/index.js';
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
const MATERIALS_DIR = join(UI_MATERIALS_DIR, 'src/materials');
const DRAFTS_DIR = join(UI_MATERIALS_DIR, 'src/design/drafts');
const PUBLISHED_DIR = join(UI_MATERIALS_DIR, 'src/design/published');
const TSC_BIN = createRequire(import.meta.url).resolve('typescript/bin/tsc', {
  paths: [REPO_ROOT],
});

/**
 * 显式化、版本化的统一低代码组件协议规范（注入给 Agent 2 的核心约束）
 */
export const COMPONENT_PROTOCOL_SPEC = {
  version: '1.0.0',
  rules: [
    'Return ONLY a JSON object {"component":"function Component(props: Props): React.ReactElement { ... }"} with exactly one complete function declaration.',
    'React and type Props are injected by the wrapper; NEVER write import/export statements or extra top-level declarations.',
    'Use React.useState for local UI interactions (tabs, search filter, favorite toggle, accordion/modal toggle). NEVER call eval, Function, fetch, or use dangerouslySetInnerHTML.',
    'Maintain strict SSR compatibility: NEVER access window, document, or localStorage during initial render.',
    'Render EVERY field declared in contract.fields using exact props keys so every operational property visibly updates rendered DOM.',
    'Mirror layout, colors, radii, spacing, and typography from task.layers via inline styles.',
  ],
  modifyExistingRules: [
    'You are upgrading an existing component (action=modify_existing). Keep backward compatibility with all existing props, layout structure, and interactions from baseComponent.sourceCode.',
    'Implement EVERY item in modifications (add_prop / update_style / add_variant / add_interaction) cleanly without breaking existing fields.',
  ],
} as const;

export function formatProtocolSpecForPrompt(isModifyExisting: boolean): string {
  const lines: string[] = [...COMPONENT_PROTOCOL_SPEC.rules];
  if (isModifyExisting) lines.push(...COMPONENT_PROTOCOL_SPEC.modifyExistingRules);
  return lines.join(' ');
}

export interface BaseComponentContext {
  kind: 'published' | 'builtin';
  type: string;
  suggestedKey?: string;
  nextVersion: number;
  existingFields: DesignContract['fields'];
  sourceCode?: string;
}

/**
 * 按需读取待改造老组件的源码与字段契约（不可变版本策略：只读不覆写老文件）
 */
export function resolveBaseComponentContext(
  baseMaterialType?: string,
): BaseComponentContext | undefined {
  if (!baseMaterialType) return undefined;

  const pubMatch = /^design\.([A-Z][A-Za-z0-9]{0,63})@(\d+)$/.exec(baseMaterialType);
  if (pubMatch) {
    const key = pubMatch[1]!;
    const ver = Number(pubMatch[2]!);
    const pubFile = join(PUBLISHED_DIR, `${key}_v${ver}.tsx`);
    const contract = getDesignContracts().find((c) => c.key === key && c.version === ver);
    const sourceCode = existsSync(pubFile) ? readFileSync(pubFile, 'utf8') : undefined;
    if (!contract && !sourceCode) return undefined;
    return {
      kind: 'published',
      type: baseMaterialType,
      suggestedKey: key,
      nextVersion: ver + 1,
      existingFields: contract?.fields ?? [],
      sourceCode,
    };
  }

  const manifest = materialRegistry.get(baseMaterialType);
  if (!manifest) return undefined;
  const defaults = manifest.defaultProps() as Record<string, unknown>;
  const existingFields: DesignContract['fields'] = manifest.fields.map((f) => {
    const rawDefault = defaults[f.key];
    const mappedType: DesignContract['fields'][number]['type'] =
      f.kind === 'number' || f.kind === 'timestamp'
        ? 'number'
        : f.kind === 'boolean'
          ? 'boolean'
          : f.kind === 'image'
            ? 'image'
            : f.kind === 'string-list' || f.kind === 'tabs-list'
              ? 'list'
              : 'text';
    const sample: DesignContract['fields'][number]['sample'] =
      mappedType === 'number'
        ? typeof rawDefault === 'number'
          ? rawDefault
          : 0
        : mappedType === 'boolean'
          ? Boolean(rawDefault)
          : mappedType === 'list'
            ? Array.isArray(rawDefault)
              ? rawDefault.map((x) =>
                  typeof x === 'object' && x && 'label' in x
                    ? String((x as { label: unknown }).label)
                    : String(x),
                )
              : []
            : typeof rawDefault === 'string'
              ? rawDefault
              : '';
    return {
      key: f.key,
      label: f.label,
      type: mappedType,
      sample,
      ...(f.aiDescription ? { helpText: f.aiDescription } : {}),
    };
  });
  const builtinFile = join(MATERIALS_DIR, `${baseMaterialType}Material.tsx`);
  return {
    kind: 'builtin',
    type: baseMaterialType,
    nextVersion: 1,
    existingFields,
    sourceCode: existsSync(builtinFile) ? readFileSync(builtinFile, 'utf8') : undefined,
  };
}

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
  options?: { key?: string; version?: number; baseContext?: BaseComponentContext },
): DesignContract {
  const baseContext =
    options?.baseContext ??
    (task.action === 'modify_existing'
      ? resolveBaseComponentContext(task.baseMaterialType)
      : undefined);

  const usedKeys = new Set<string>();
  const uniqueKey = (raw: string, idx: number) => {
    const base = sanitizePropKey(raw, idx);
    let candidate = base;
    let suffix = 2;
    while (usedKeys.has(candidate)) candidate = base + suffix++;
    usedKeys.add(candidate);
    return candidate;
  };

  const taskImages = task.layers
    .map((l) => l.image?.src || l.stack?.backgroundImage)
    .filter((src): src is string => Boolean(src));
  let imgCursor = 0;
  const usedTextIndexes = new Set<number>();

  const coercePropSample = (
    mappedType: DesignContract['fields'][number]['type'],
    rawSample: string,
    textIndex?: number,
  ): DesignContract['fields'][number]['sample'] => {
    if (mappedType === 'number') {
      const m = /-?\d+(?:\.\d+)?/.exec(rawSample.replace(/,/g, ''));
      return m ? Number(m[0]) : 0;
    }
    if (mappedType === 'boolean') {
      return /^true|1|yes$/i.test(rawSample.trim());
    }
    if (mappedType === 'list') {
      const parts = rawSample
        .split(/[\n,，、/|]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      return parts.length > 0 ? parts : task.texts.slice(0, 6);
    }
    if (mappedType === 'image') {
      return /^https?:\/\//i.test(rawSample)
        ? rawSample
        : taskImages[imgCursor++] || 'https://example.com/placeholder.png';
    }
    return rawSample || (textIndex !== undefined ? task.texts[textIndex]! : '');
  };

  const findTextIndex = (rawSample: string, mappedType: DesignContract['fields'][number]['type']) => {
    if (!rawSample || (mappedType !== 'text' && mappedType !== 'number')) return undefined;
    const exactIdx = task.texts.findIndex(
      (t, idx) => !usedTextIndexes.has(idx) && t.trim() === rawSample.trim(),
    );
    if (exactIdx >= 0) {
      usedTextIndexes.add(exactIdx);
      return exactIdx;
    }
    const partialIdx = task.texts.findIndex(
      (t, idx) =>
        !usedTextIndexes.has(idx) &&
        t.trim().length > 0 &&
        (t.includes(rawSample.trim()) || rawSample.trim().includes(t.trim())),
    );
    if (partialIdx >= 0) {
      usedTextIndexes.add(partialIdx);
      return partialIdx;
    }
    return undefined;
  };

  let contractFields: DesignContract['fields'] = [];

  // modify_existing 模式：优先完整保留老组件已有字段，再增量合并修改清单中的 add_prop 字段
  if (task.action === 'modify_existing' && baseContext?.existingFields.length) {
    for (const f of baseContext.existingFields) {
      usedKeys.add(f.key);
      contractFields.push({ ...f });
    }
    for (const [idx, mod] of (task.modifications ?? []).entries()) {
      if (mod.kind !== 'add_prop' || !mod.targetProp) continue;
      const normalizedKey = sanitizePropKey(mod.targetProp, idx);
      if (usedKeys.has(normalizedKey)) continue;
      usedKeys.add(normalizedKey);
      const mappedType: DesignContract['fields'][number]['type'] =
        mod.propType === 'image' ||
        mod.propType === 'number' ||
        mod.propType === 'boolean' ||
        mod.propType === 'list'
          ? mod.propType
          : 'text';
      const rawSample = mod.sample ?? '';
      const textIndex = findTextIndex(rawSample, mappedType);
      contractFields.push({
        key: normalizedKey,
        label: mod.label || mod.targetProp,
        type: mappedType,
        sample: coercePropSample(mappedType, rawSample, textIndex),
        helpText: mod.description,
        ...(textIndex !== undefined ? { textIndex } : {}),
      });
    }
    for (const [i, prop] of (task.suggestedProps ?? []).entries()) {
      const normalizedKey = sanitizePropKey(prop.key, i);
      if (usedKeys.has(normalizedKey)) continue;
      usedKeys.add(normalizedKey);
      const mappedType: DesignContract['fields'][number]['type'] =
        prop.type === 'image' ||
        prop.type === 'number' ||
        prop.type === 'boolean' ||
        prop.type === 'list'
          ? prop.type
          : 'text';
      const rawSample = prop.sample ?? '';
      const textIndex = findTextIndex(rawSample, mappedType);
      contractFields.push({
        key: normalizedKey,
        label: prop.label || prop.key,
        type: mappedType,
        sample: coercePropSample(mappedType, rawSample, textIndex),
        ...(prop.helpText ? { helpText: prop.helpText } : {}),
        ...(prop.required !== undefined ? { required: prop.required } : {}),
        ...(textIndex !== undefined ? { textIndex } : {}),
      });
    }
  } else if (task.suggestedProps?.length) {
    contractFields = task.suggestedProps.slice(0, 16).map((prop, i) => {
      const mappedType: DesignContract['fields'][number]['type'] =
        prop.type === 'image' ||
        prop.type === 'number' ||
        prop.type === 'boolean' ||
        prop.type === 'list'
          ? prop.type
          : 'text';
      const rawSample = prop.sample ?? '';
      const textIndex = findTextIndex(rawSample, mappedType);
      return {
        key: uniqueKey(prop.key, i),
        label: prop.label || prop.key,
        type: mappedType,
        sample: coercePropSample(mappedType, rawSample, textIndex),
        ...(prop.helpText ? { helpText: prop.helpText } : {}),
        ...(prop.required !== undefined ? { required: prop.required } : {}),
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

  const modSummary = task.modifications?.length
    ? ` [增量修改: ${task.modifications.map((m) => m.description).join('；')}]`
    : '';

  return designContractSchema.parse({
    key:
      options?.key ||
      (baseContext?.kind === 'published' ? baseContext.suggestedKey : undefined) ||
      task.componentName ||
      'Layer' + createHash('sha256').update(task.matchKey).digest('hex').slice(0, 12),
    version: Number(options?.version ?? baseContext?.nextVersion ?? 1),
    title: task.name,
    matchKey: task.matchKey,
    purpose: (task.requirement || task.name) + modSummary,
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
  versionId?: string;
  bundleUrl?: string;
  bundleIntegrity?: string;
  attempts: number;
  model: string;
  totalMs: number;
  editDiffRatio: number;
  verification: CodingVerificationReport;
}

@Injectable()
export class CodingAgentService {
  private readonly registryRepo: IMaterialRegistryRepository;
  private readonly objectStorage: IObjectStorageService;

  constructor(
    @Optional() @Inject(MATERIAL_REGISTRY_PORT) registryRepo?: IMaterialRegistryRepository,
    @Optional() @Inject(OBJECT_STORAGE_PORT) objectStorage?: IObjectStorageService,
  ) {
    this.registryRepo = registryRepo ?? new LocalMaterialRegistryRepository();
    this.objectStorage = objectStorage ?? new LocalObjectStorageAdapter();
  }

  async resolveBaseComponentContextAsync(
    baseMaterialType?: string,
  ): Promise<BaseComponentContext | undefined> {
    if (!baseMaterialType) return undefined;
    const remote = await this.registryRepo.getVersionByType(baseMaterialType);
    if (remote) {
      const latest = await this.registryRepo.getLatestPublishedVersionNumber(remote.componentKey);
      return {
        kind: 'published',
        type: baseMaterialType,
        suggestedKey: remote.componentKey,
        nextVersion: Math.max(latest, remote.version ?? remote.manifest.version) + 1,
        existingFields: remote.manifest.fields,
        sourceCode: remote.sourceCode,
      };
    }
    return resolveBaseComponentContext(baseMaterialType);
  }

  async generate(
    rawTask: unknown,
    options?: { key?: string; version?: number; template?: string; actor?: string },
  ): Promise<CodingGenerationResult> {
    const task = componentTaskSchema.parse(rawTask);
    const startedAt = Date.now();
    const baseContext =
      task.action === 'modify_existing'
        ? await this.resolveBaseComponentContextAsync(task.baseMaterialType)
        : undefined;
    const contract = buildContractFromTask(task, { ...options, baseContext });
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

    const isModifyExisting = task.action === 'modify_existing';
    const userPayload: Record<string, unknown> = {
      protocolSpecVersion: COMPONENT_PROTOCOL_SPEC.version,
      contract,
      task: compactTask,
    };
    if (isModifyExisting && baseContext) {
      userPayload.baseComponent = {
        kind: baseContext.kind,
        type: baseContext.type,
        existingFields: baseContext.existingFields,
        sourceCode: baseContext.sourceCode?.slice(0, 6000),
      };
      userPayload.modifications = task.modifications ?? [];
    }

    const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
      {
        role: 'system',
        content: formatProtocolSpecForPrompt(isModifyExisting),
      },
      { role: 'user', content: JSON.stringify(userPayload) },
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

        // 编译零依赖远程 ESM 工厂包并写入对象存储 + 物料注册中心
        const bundleOut = await bundleRemoteMaterial(contract, component);
        const draftTag = `draft-${bundleOut.contentHash8}`;
        const uploaded = await this.objectStorage.putObject({
          key: `materials/drafts/${contract.key}/${draftTag}.mjs`,
          body: bundleOut.bundleCode,
          contentType: 'application/javascript; charset=utf-8',
        });
        const storedDraft = await this.registryRepo.createDraftVersion({
          componentKey: contract.key,
          draftTag,
          baseType: task.baseMaterialType,
          manifest: contract,
          sourceCode: fullSource,
          bundleUrl: uploaded.cdnUrl,
          bundleIntegrity: bundleOut.bundleIntegrity,
          verification,
          createdBy: options?.actor ?? 'local-user',
        });

        return {
          key: contract.key,
          draftType:
            process.env.STORAGE_MODE === 'cloud'
              ? storedDraft.type
              : `design.${contract.key}@dev`,
          draftPath: `packages/ui-materials/src/design/drafts/${contract.key}.tsx`,
          mode: template ? 'template' : 'model',
          model: modelName,
          attempts: attempt,
          totalMs,
          contract,
          traces,
          verification,
          sourceCode: fullSource,
          versionId: storedDraft.id,
          draftTag,
          bundleUrl: uploaded.cdnUrl,
          bundleIntegrity: bundleOut.bundleIntegrity,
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

  async publish(
    targetArg: string,
    options?: { draftVersionId?: string; editedSource?: string; actor?: string },
  ): Promise<PublishComponentResult> {
    let source: string;
    let localFile: string | null = null;
    let baselineSource: string | null = null;

    if (options?.draftVersionId) {
      const draftRec = await this.registryRepo.getVersionById(options.draftVersionId);
      if (!draftRec) {
        throw new Error(`找不到草稿版本记录: ${options.draftVersionId}`);
      }
      baselineSource = draftRec.sourceCode;
      source = options.editedSource ?? draftRec.sourceCode;
    } else if (options?.editedSource) {
      source = options.editedSource;
    } else {
      localFile = this.resolvePublishTarget(targetArg);
      source = readFileSync(localFile, 'utf8');
    }

    mkdirSync(WORK_DIR, { recursive: true });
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

      const componentFn = extractComponentFunctionFromSource(source);
      const latestVer = await this.registryRepo.getLatestPublishedVersionNumber(c.key);
      const nextVersion = Math.max(latestVer + 1, c.version);
      const finalContract: DesignContract = { ...c, version: nextVersion };

      // 编译并上传不可变正式版远程 ESM 至 OSS/CDN
      const bundleOut = await bundleRemoteMaterial(finalContract, componentFn);
      const uploaded = await this.objectStorage.putObject({
        key: `materials/published/${c.key}/v${nextVersion}.${bundleOut.contentHash8}.mjs`,
        body: bundleOut.bundleCode,
        contentType: 'application/javascript; charset=utf-8',
      });

      const traceCandidates = [
        ...(localFile ? [join(dirname(localFile), 'run.json')] : []),
        join(WORK_DIR, c.key + '.run.json'),
      ];
      const traceFile = traceCandidates.find((p) => existsSync(p));
      const generatedBaselineFile = join(WORK_DIR, c.key + '.generated.tsx');
      const baseline =
        baselineSource ??
        (existsSync(generatedBaselineFile) ? readFileSync(generatedBaselineFile, 'utf8') : null);
      const editDiffRatio = baseline ? computeEditDiffRatio(baseline, source) : 0;

      // 在物料注册中心原子写入正式版本（数据库唯一约束防并发冲突）
      const storedPublished = await this.registryRepo.promoteToPublished({
        componentKey: c.key,
        expectedVersion: nextVersion,
        manifest: finalContract,
        sourceCode: source,
        bundleUrl: uploaded.cdnUrl,
        bundleIntegrity: bundleOut.bundleIntegrity,
        verification,
        editDiffRatio,
        publishedBy: options?.actor ?? 'local-user',
      });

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

      const name = finalContract.key + '_v' + finalContract.version;
      // 非云端模式下保留同步写本地 published/ 的兼容行为
      if (process.env.STORAGE_MODE !== 'cloud') {
        mkdirSync(PUBLISHED_DIR, { recursive: true });
        const lock = join(PUBLISHED_DIR, '.publish-lock');
        mkdirSync(lock);
        try {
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
        } finally {
          rmSync(lock, { recursive: true, force: true });
        }
      }

      return {
        key: finalContract.key,
        version: finalContract.version,
        type: designType(finalContract),
        publishedPath: `packages/ui-materials/src/design/published/${name}.tsx`,
        versionId: storedPublished.id,
        bundleUrl: uploaded.cdnUrl,
        bundleIntegrity: bundleOut.bundleIntegrity,
        attempts,
        model: modelName,
        totalMs,
        editDiffRatio,
        verification,
      };
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  }

  async listLibraryAsync() {
    const base = this.listLibrary();
    const remotePublished = await this.registryRepo.listVersions({ status: 'published' });
    const remoteDrafts = await this.registryRepo.listVersions({ status: 'draft' });

    const publishedMap = new Map<string, DesignContract & { bundleUrl?: string; bundleIntegrity?: string; versionId?: string }>();
    for (const c of base.published) {
      publishedMap.set(designType(c), c);
    }
    for (const r of remotePublished) {
      publishedMap.set(r.type, {
        ...r.manifest,
        bundleUrl: r.bundleUrl,
        bundleIntegrity: r.bundleIntegrity,
        versionId: r.id,
      });
    }

    return {
      builtin: base.builtin,
      published: [...publishedMap.values()],
      draftFiles: base.draftFiles,
      remoteDrafts: remoteDrafts.map((d) => ({
        id: d.id,
        key: d.componentKey,
        type: d.type,
        draftTag: d.draftTag,
        title: d.manifest.title,
        bundleUrl: d.bundleUrl,
        bundleIntegrity: d.bundleIntegrity,
        createdAt: d.createdAt,
      })),
    };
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
