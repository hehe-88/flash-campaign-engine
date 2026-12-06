import { describe, expect, it } from 'vitest';
import type { DesignContract } from '@flash/schema-protocol';
import {
  buildDockerSandboxArgs,
  bundleRemoteMaterial,
  executeInSandbox,
  runSandboxRequest,
  validateComponentAst,
} from '../index.js';

const SAMPLE_CONTRACT: DesignContract = {
  key: 'RemotePromoBadge',
  version: 1,
  title: '活动促销徽章',
  purpose: '展示可切换状态的活动角标',
  matchKey: 'promo-badge',
  fields: [
    { key: 'title', label: '主标题', type: 'text', sample: '双十一狂欢' },
    { key: 'discount', label: '折扣数', type: 'number', sample: 5 },
  ],
};

const VALID_COMPONENT = `function Component(props: Props): React.ReactElement {
  const [expanded, setExpanded] = React.useState(false);
  return (
    <div style={{ padding: 12, borderRadius: 8, background: '#fff' }}>
      <h3>{props.title}</h3>
      <span>{props.discount}折</span>
      <button type="button" onClick={() => setExpanded((v) => !v)}>
        {expanded ? '收起规则' : '查看规则'}
      </button>
    </div>
  );
}`;

describe('sandbox-runner', () => {
  it('blocks dangerous AST calls and attributes', () => {
    expect(() =>
      validateComponentAst(`function Component(props: Props) { fetch('https://evil.com'); return <div />; }`),
    ).toThrow(/Forbidden call "fetch\(\)"/);

    expect(() =>
      validateComponentAst(`function Component(props: Props) { return <div>{process.env.SECRET}</div>; }`),
    ).toThrow(/Forbidden access to "process"/);

    expect(() =>
      validateComponentAst(
        `function Component(props: Props) { return <div dangerouslySetInnerHTML={{ __html: 'x' }} />; }`,
      ),
    ).toThrow(/dangerouslySetInnerHTML/);

    expect(() =>
      validateComponentAst(`function Component(props: Props) { new Function('return 1')(); return <div />; }`),
    ).toThrow(/new Function/);
  });

  it('bundles zero-import factory ESM with valid sha256 integrity', async () => {
    const out = await bundleRemoteMaterial(SAMPLE_CONTRACT, VALID_COMPONENT);
    expect(out.bundleCode).toContain('createRelease');
    expect(out.bundleCode).not.toMatch(/\bimport\s+.*from\s+['"]react['"]/);
    expect(out.bundleIntegrity).toMatch(/^sha256-[A-Za-z0-9+/=]+$/);
    expect(out.sizeBytes).toBeGreaterThan(100);
  });

  it('passes full 4-gate verification and bundling inprocess', async () => {
    const res = await runSandboxRequest({
      mode: 'verify_and_bundle',
      contract: SAMPLE_CONTRACT,
      componentCode: VALID_COMPONENT,
    });
    expect(res.ok).toBe(true);
    expect(res.verification?.ssrDualModePassed).toBe(true);
    expect(res.verification?.propSensitivity.rate).toBe(100);
    expect(res.verification?.interactionSmoke.passed).toBe(true);
    expect(res.bundleCode).toContain('createRelease');
  }, 30000);

  it('executes verification inside isolated subprocess and enforces timeout on infinite loops', async () => {
    const okRes = await executeInSandbox(
      {
        mode: 'verify_and_bundle',
        contract: SAMPLE_CONTRACT,
        componentCode: VALID_COMPONENT,
        skipTypecheck: true,
      },
      { mode: 'subprocess', timeoutMs: 12000 },
    );
    expect(okRes.ok).toBe(true);
    expect(okRes.verification?.ssrDualModePassed).toBe(true);

    const infiniteLoop = `function Component(props: Props): React.ReactElement {
      while (true) {}
      return <div>{props.title}{props.discount}</div>;
    }`;
    const timeoutRes = await executeInSandbox(
      {
        mode: 'verify_only',
        contract: SAMPLE_CONTRACT,
        componentCode: infiniteLoop,
        skipTypecheck: true,
      },
      { mode: 'subprocess', timeoutMs: 1200 },
    );
    expect(timeoutRes.ok).toBe(false);
    expect(timeoutRes.error).toContain('超时');
  }, 30000);

  it('builds hardened docker sandbox arguments', () => {
    const args = buildDockerSandboxArgs({ dockerRuntime: 'runsc' });
    expect(args).toContain('--network=none');
    expect(args).toContain('--read-only');
    expect(args).toContain('--runtime=runsc');
    expect(args).toContain('--cap-drop=ALL');
    expect(args).toContain('--user=10001:10001');
    expect(args).toContain('--memory=512m');
  });
});
