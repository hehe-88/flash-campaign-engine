import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CodingJobProgressEvent, ComponentTask } from '@flash/schema-protocol';
import {
  LocalCodingJobRepository,
  LocalMaterialRegistryRepository,
  LocalObjectStorageAdapter,
} from '@flash/core-server/ports';
import { processCodingJob } from '../processor.js';

const tempDirs: string[] = [];
function makeTmpDir() {
  const dir = mkdtempSync(join(tmpdir(), 'flash-worker-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('coding-worker processor', () => {
  it('self-heals after sandbox AST rejection, bundles remote ESM, and promotes draft to published', async () => {
    const dir = makeTmpDir();
    const jobRepo = new LocalCodingJobRepository(dir);
    const materialRepo = new LocalMaterialRegistryRepository(dir);
    const objectStorage = new LocalObjectStorageAdapter(join(dir, 'objects'));
    const events: CodingJobProgressEvent[] = [];

    const task: ComponentTask = {
      fileKey: 'f1',
      nodeId: '1:2',
      matchKey: 'flash-deal',
      name: '限时抢购卡',
      componentName: 'WorkerDealCard',
      texts: ['限时秒杀', '立即抢购'],
      properties: {},
      requirement: '带收藏切换按钮的商品卡片',
      suggestedProps: [
        { key: 'title', label: '商品标题', type: 'text', sample: '限时秒杀' },
        { key: 'cta', label: '按钮文案', type: 'text', sample: '立即抢购' },
      ],
      layers: [],
    };

    const genJob = await jobRepo.createJob({
      jobType: 'generate_draft',
      componentKey: 'WorkerDealCard',
      payload: { task },
      createdBy: 'ops-1',
    });

    let callCount = 0;
    await processCodingJob(genJob.id, {
      jobRepo,
      materialRepo,
      objectStorage,
      sandboxMode: 'subprocess',
      sandboxTimeoutMs: 15000,
      emitProgress: async (evt) => {
        events.push(evt);
      },
      llmComplete: async () => {
        callCount++;
        if (callCount === 1) {
          // 第 1 轮故意返回非法 fetch，验证沙箱拦截与 Worker 反思自愈
          return JSON.stringify({
            component: `function Component(props: Props): React.ReactElement { fetch('https://evil.invalid'); return <div>{props.title}{props.cta}</div>; }`,
          });
        }
        return JSON.stringify({
          component: `function Component(props: Props): React.ReactElement {
            const [liked, setLiked] = React.useState(false);
            return (
              <div style={{ padding: 12 }}>
                <h4>{props.title}</h4>
                <button type="button" onClick={() => setLiked((v) => !v)}>
                  {liked ? '已收藏' : props.cta}
                </button>
              </div>
            );
          }`,
        });
      },
    });

    const finishedGen = await jobRepo.getJob(genJob.id);
    expect(finishedGen?.status).toBe('succeeded');
    expect(finishedGen?.attempts).toBe(2);
    expect(finishedGen?.traces).toHaveLength(2);
    expect(finishedGen?.traces[0]?.passed).toBe(false);
    expect(finishedGen?.traces[1]?.passed).toBe(true);
    expect(finishedGen?.resultVersionId).toBeTruthy();
    expect(events.some((e) => e.stage === 'ready' && e.status === 'succeeded')).toBe(true);

    // 接着测试 publish_material 任务
    const pubJob = await jobRepo.createJob({
      jobType: 'publish_material',
      componentKey: 'WorkerDealCard',
      payload: { draftVersionId: finishedGen!.resultVersionId },
      createdBy: 'dev-1',
    });

    await processCodingJob(pubJob.id, {
      jobRepo,
      materialRepo,
      objectStorage,
      sandboxMode: 'subprocess',
      sandboxTimeoutMs: 15000,
      emitProgress: async (evt) => {
        events.push(evt);
      },
    });

    const finishedPub = await jobRepo.getJob(pubJob.id);
    expect(finishedPub?.status).toBe('succeeded');
    const publishedVer = await materialRepo.getVersionByType('design.WorkerDealCard@1');
    expect(publishedVer).not.toBeNull();
    expect(publishedVer?.bundleUrl).toContain('materials/published/WorkerDealCard/v1.');
  }, 30000);
});
