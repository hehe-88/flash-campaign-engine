import { createHash } from 'node:crypto';
import * as esbuild from 'esbuild';
import ts from 'typescript';
import type { DesignContract } from '@flash/schema-protocol';

export interface RemoteBundleOutput {
  bundleCode: string;
  bundleIntegrity: string;
  contentHash8: string;
  sizeBytes: number;
}

export function tsTypeForField(fieldType: DesignContract['fields'][number]['type']): string {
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

/**
 * 强约束 AST 安全门禁：
 * 1. 必须仅包含单个名为 Component 的函数声明（无 import/export/顶层副作用）
 * 2. 禁止 eval / Function / fetch / require / process / dangerouslySetInnerHTML
 */
export function validateComponentAst(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new Error('Model response must contain a string "component" field.');
  }
  const cleaned = raw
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

  let forbiddenError: string | null = null;
  const visit = (node: ts.Node) => {
    if (forbiddenError) return;
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const fn = node.expression.text;
      if (['eval', 'Function', 'fetch', 'require'].includes(fn)) {
        forbiddenError = `Forbidden call "${fn}()" inside generated component.`;
        return;
      }
    }
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
      if (node.expression.text === 'Function') {
        forbiddenError = 'Forbidden constructor "new Function()" inside generated component.';
        return;
      }
    }
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'process'
    ) {
      forbiddenError = 'Forbidden access to "process" inside generated component.';
      return;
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

/**
 * 从完整封装好的 TSX 源码中提取出 `function Component(...) { ... }` 片段
 */
export function extractComponentFunctionFromSource(fullSource: string): string {
  const file = ts.createSourceFile(
    'full.tsx',
    fullSource,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  for (const stmt of file.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === 'Component' && stmt.body) {
      return stmt.getText(file);
    }
  }
  throw new Error('无法从组件源码中提取 function Component 声明');
}

/**
 * 生成可归档、可通过 tsc --strict 校验的标准 TSX 源码
 */
export function wrapComponentSource(contract: DesignContract, componentCode: string): string {
  return [
    "import React from 'react';",
    'export const manifest = ' + JSON.stringify(contract, null, 2) + ';',
    'type Props = { ' +
      contract.fields.map((f) => f.key + ': ' + tsTypeForField(f.type)).join('; ') +
      ' };',
    componentCode,
    'const sample: Props = ' +
      JSON.stringify(Object.fromEntries(contract.fields.map((f) => [f.key, f.sample]))) +
      ';',
    'export default { manifest, render: (values: Record<string, unknown>) => <Component {...sample} {...(values as Partial<Props>)} /> };',
    '',
  ].join('\n');
}

/**
 * 将通过门禁的组件源码编译为零外部 import 的浏览器远程 ESM 工厂包：
 *   export const manifest = ...;
 *   export function createRelease(React) { ... return { manifest, render }; }
 * 宿主传入自身 React 实例，彻底避免多 React 实例 Hooks 冲突与 Import Map 依赖。
 */
export async function bundleRemoteMaterial(
  contract: DesignContract,
  componentCode: string,
): Promise<RemoteBundleOutput> {
  const safeComponent = validateComponentAst(componentCode);
  const propsType =
    'type Props = { ' +
    contract.fields.map((f) => f.key + ': ' + tsTypeForField(f.type)).join('; ') +
    ' };';
  const sampleObj = Object.fromEntries(contract.fields.map((f) => [f.key, f.sample]));

  const browserEntry = [
    `export const manifest = ${JSON.stringify(contract)};`,
    `const sample = ${JSON.stringify(sampleObj)};`,
    `export function createRelease(React: typeof import('react')) {`,
    `  ${propsType}`,
    `  ${safeComponent}`,
    `  return {`,
    `    manifest,`,
    `    render: (values: Record<string, unknown>) => React.createElement(Component, Object.assign({}, sample, values) as Props),`,
    `  };`,
    `}`,
  ].join('\n');

  const result = await esbuild.build({
    stdin: {
      contents: browserEntry,
      loader: 'tsx',
      sourcefile: `${contract.key}.remote.tsx`,
    },
    format: 'esm',
    target: 'es2020',
    jsx: 'transform',
    jsxFactory: 'React.createElement',
    jsxFragment: 'React.Fragment',
    minify: true,
    bundle: false,
    write: false,
  });

  const output = result.outputFiles?.[0];
  if (!output) {
    throw new Error('esbuild 未生成远程组件产物');
  }

  const bundleCode = output.text;
  const hash = createHash('sha256').update(bundleCode, 'utf8');
  const digestBase64 = hash.digest('base64');
  const contentHash8 = createHash('sha256').update(bundleCode, 'utf8').digest('hex').slice(0, 8);

  return {
    bundleCode,
    bundleIntegrity: `sha256-${digestBase64}`,
    contentHash8,
    sizeBytes: Buffer.byteLength(bundleCode, 'utf8'),
  };
}
