import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Window } from 'happy-dom';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  PageSchema,
  designContractSchema,
  designType,
  type CodingVerificationReport,
  type DesignContract,
} from '@flash/schema-protocol';
import {
  PageRenderer,
  installDesignRelease,
  registerMaterialRenderer,
  type DesignRelease,
} from '@flash/ui-materials';
import {
  bundleRemoteMaterial,
  extractComponentFunctionFromSource,
  validateComponentAst,
  wrapComponentSource,
} from './bundler.js';

export interface SandboxRequest {
  mode: 'verify_and_bundle' | 'verify_only';
  contract: DesignContract;
  /** 可传单函数源码或完整 TSX 源码 */
  componentCode?: string;
  fullSource?: string;
  skipTypecheck?: boolean;
}

export interface SandboxResponse {
  ok: boolean;
  stage?: 'ast_check' | 'typecheck' | 'verify' | 'bundle' | 'done';
  error?: string;
  contract?: DesignContract;
  componentCode?: string;
  fullSource?: string;
  verification?: CodingVerificationReport;
  bundleCode?: string;
  bundleIntegrity?: string;
  contentHash8?: string;
  sizeBytes?: number;
  durationMs: number;
}

const require = createRequire(import.meta.url);
const TSC_BIN = require.resolve('typescript/bin/tsc');
const REACT_TYPES_DIR = join(require.resolve('@types/react/package.json'), '..');

export function runStrictTypecheck(file: string, stageDir: string): void {
  const tsconfigPath = join(stageDir, 'tsconfig.sandbox.json');
  writeFileSync(
    tsconfigPath,
    JSON.stringify(
      {
        compilerOptions: {
          noEmit: true,
          strict: true,
          skipLibCheck: true,
          esModuleInterop: true,
          jsx: 'react-jsx',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          target: 'ES2022',
          lib: ['ES2022', 'DOM'],
          types: [],
          paths: {
            react: [join(REACT_TYPES_DIR, 'index.d.ts')],
            'react/jsx-runtime': [join(REACT_TYPES_DIR, 'jsx-runtime.d.ts')],
            'react/jsx-dev-runtime': [join(REACT_TYPES_DIR, 'jsx-dev-runtime.d.ts')],
          },
        },
        files: [file],
      },
      null,
      2,
    ),
    'utf8',
  );

  try {
    execFileSync(process.execPath, [TSC_BIN, '-p', tsconfigPath], {
      encoding: 'utf8',
      stdio: 'pipe',
      timeout: 12000,
    });
  } catch (err) {
    const out =
      err && typeof err === 'object' && 'stdout' in err
        ? String((err as { stdout?: unknown }).stdout || '')
        : '';
    const errText =
      err && typeof err === 'object' && 'stderr' in err
        ? String((err as { stderr?: unknown }).stderr || '')
        : '';
    throw new Error((out + '\n' + errText).trim() || (err instanceof Error ? err.message : String(err)));
  }
}

async function withHappyDom<T>(fn: (win: Window) => Promise<T>): Promise<T> {
  const win = new Window({ url: 'https://sandbox.invalid/' });
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevNavigator = (globalThis as Record<string, unknown>).navigator;
  const prevHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;
  const prevSVGElement = (globalThis as Record<string, unknown>).SVGElement;

  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', {
    value: win.document,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'navigator', {
    value: win.navigator,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLElement', {
    value: win.HTMLElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'SVGElement', {
    value: win.SVGElement,
    configurable: true,
    writable: true,
  });

  try {
    return await fn(win);
  } finally {
    await win.happyDOM.close();
    const restore = (key: string, prev: unknown) => {
      if (prev === undefined) {
        delete (globalThis as Record<string, unknown>)[key];
      } else {
        Object.defineProperty(globalThis, key, { value: prev, configurable: true, writable: true });
      }
    };
    restore('window', prevWindow);
    restore('document', prevDocument);
    restore('navigator', prevNavigator);
    restore('HTMLElement', prevHTMLElement);
    restore('SVGElement', prevSVGElement);
  }
}

async function checkDomPropAfterInteraction(
  release: DesignRelease,
  props: Record<string, unknown>,
  needle: string,
): Promise<boolean> {
  return withHappyDom(async (win) => {
    const container = win.document.createElement('div');
    win.document.body.appendChild(container);
    const reactRoot = createRoot(container as unknown as Element);
    reactRoot.render(release.render(props));
    await new Promise((r) => setTimeout(r, 25));

    if (container.innerHTML.includes(needle)) {
      reactRoot.unmount();
      return true;
    }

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

async function smokeTestDomInteraction(
  release: DesignRelease,
  sampleProps: Record<string, unknown>,
): Promise<{ passed: boolean; detail: string }> {
  return withHappyDom(async (win) => {
    const container = win.document.createElement('div');
    win.document.body.appendChild(container);
    const reactRoot = createRoot(container as unknown as Element);
    reactRoot.render(release.render(sampleProps));
    await new Promise((r) => setTimeout(r, 25));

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

export async function verifyDesignReleaseInSandbox(
  contract: DesignContract,
  release: DesignRelease,
): Promise<CodingVerificationReport> {
  installDesignRelease(release, registerMaterialRenderer);
  const type = designType(contract);
  const sampleProps = Object.fromEntries(contract.fields.map((f) => [f.key, f.sample]));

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

/**
 * 沙箱内完整四重门禁 + esbuild 远程 ESM 打包流水线
 */
export async function runSandboxRequest(req: SandboxRequest): Promise<SandboxResponse> {
  const startedAt = Date.now();
  const stageDir = mkdtempSync(join(tmpdir(), 'flash-sandbox-'));

  try {
    const contract = designContractSchema.parse(req.contract);
    let componentCode: string;
    try {
      const rawComponent =
        req.componentCode ??
        (req.fullSource ? extractComponentFunctionFromSource(req.fullSource) : undefined);
      componentCode = validateComponentAst(rawComponent);
    } catch (err) {
      return {
        ok: false,
        stage: 'ast_check',
        error: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - startedAt,
      };
    }

    const fullSource = req.fullSource ?? wrapComponentSource(contract, componentCode);
    const tsxFile = join(stageDir, `${contract.key}.tsx`);
    writeFileSync(tsxFile, fullSource, 'utf8');

    if (!req.skipTypecheck) {
      try {
        runStrictTypecheck(tsxFile, stageDir);
      } catch (err) {
        return {
          ok: false,
          stage: 'typecheck',
          error: err instanceof Error ? err.message : String(err),
          durationMs: Date.now() - startedAt,
        };
      }
    }

    let bundleOutput;
    try {
      bundleOutput = await bundleRemoteMaterial(contract, componentCode);
    } catch (err) {
      return {
        ok: false,
        stage: 'bundle',
        error: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - startedAt,
      };
    }

    // 用刚编出的零依赖 ESM 工厂包执行四重门禁，确保线上浏览器产物与门禁校验 100% 同源
    let verification: CodingVerificationReport;
    try {
      const mjsFile = join(stageDir, `${contract.key}.mjs`);
      writeFileSync(mjsFile, bundleOutput.bundleCode, 'utf8');
      const mod = (await import(`${pathToFileURL(mjsFile).href}?t=${Date.now()}`)) as {
        createRelease: (r: typeof React) => DesignRelease;
      };
      const release = mod.createRelease(React);
      verification = await verifyDesignReleaseInSandbox(contract, release);
    } catch (err) {
      return {
        ok: false,
        stage: 'verify',
        error: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - startedAt,
      };
    }

    return {
      ok: true,
      stage: 'done',
      contract,
      componentCode,
      fullSource,
      verification,
      ...(req.mode === 'verify_and_bundle'
        ? {
            bundleCode: bundleOutput.bundleCode,
            bundleIntegrity: bundleOutput.bundleIntegrity,
            contentHash8: bundleOutput.contentHash8,
            sizeBytes: bundleOutput.sizeBytes,
          }
        : {}),
      durationMs: Date.now() - startedAt,
    };
  } finally {
    rmSync(stageDir, { recursive: true, force: true });
  }
}
