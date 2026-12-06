import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BadRequestException, ForbiddenException, UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { afterEach, describe, expect, it } from 'vitest';
import type { CodingJobProgressEvent, ComponentTask } from '@flash/schema-protocol';
import { AuthRbacGuard, ROLES_KEY, signHs256Jwt } from '../auth/auth.guard.js';
import { CodingAgentService } from '../design/coding-agent.service.js';
import { DesignController } from '../design/design.controller.js';
import { GitPrService } from '../design/git-pr.service.js';
import { PagesService } from '../pages/pages.service.js';
import {
  LocalCodingJobDispatcher,
  LocalCodingJobRepository,
  LocalMaterialRegistryRepository,
  LocalObjectStorageAdapter,
  LocalPageRepository,
  MemoryCacheService,
} from '../ports/index.js';

const tempDirs: string[] = [];
function makeTmpDir() {
  const dir = mkdtempSync(join(tmpdir(), 'flash-online-api-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  delete process.env.AUTH_MODE;
  delete process.env.AUTH_JWT_SECRET;
  delete process.env.EXECUTION_MODE;
  const draftFile = join(process.cwd(), '../../packages/ui-materials/src/design/drafts/OnlineSearchBar.tsx');
  rmSync(draftFile, { force: true });
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function createMockExecutionContext(
  headers: Record<string, string>,
  roles?: string[],
): ExecutionContext {
  const handler = () => {};
  if (roles) Reflect.defineMetadata(ROLES_KEY, roles, handler);
  const req = { headers, socket: { remoteAddress: '127.0.0.1' } };
  return {
    getHandler: () => handler,
    getClass: () => class MockCtrl {},
    switchToHttp: () => ({
      getRequest: () => req,
    }),
  } as unknown as ExecutionContext;
}

describe('Online API, RBAC, async SSE jobs, remote resolve, and page release', () => {
  it('enforces JWT signature and RBAC roles in AuthRbacGuard', () => {
    process.env.AUTH_MODE = 'jwt';
    process.env.AUTH_JWT_SECRET = 'super-secret-key';
    const guard = new AuthRbacGuard();

    expect(() => guard.canActivate(createMockExecutionContext({}, ['ops']))).toThrow(
      UnauthorizedException,
    );

    const opsToken = signHs256Jwt({ sub: 'ops-alice', role: 'ops' }, 'super-secret-key');
    expect(
      guard.canActivate(
        createMockExecutionContext({ authorization: `Bearer ${opsToken}` }, ['ops', 'developer']),
      ),
    ).toBe(true);

    // ops cannot call developer-only endpoints (e.g. publish / git-pr)
    expect(() =>
      guard.canActivate(
        createMockExecutionContext({ authorization: `Bearer ${opsToken}` }, ['developer', 'admin']),
      ),
    ).toThrow(ForbiddenException);

    const devToken = signHs256Jwt({ sub: 'dev-bob', role: 'developer' }, 'super-secret-key');
    expect(
      guard.canActivate(
        createMockExecutionContext({ authorization: `Bearer ${devToken}` }, ['developer', 'admin']),
      ),
    ).toBe(true);
  });

  it('runs async generate job -> resolves remote ESM -> publishes -> dry-run Git PR -> publishes immutable PageRelease', async () => {
    const dir = makeTmpDir();
    const materialRepo = new LocalMaterialRegistryRepository(dir);
    const objectStore = new LocalObjectStorageAdapter(join(dir, 'objects'));
    const jobRepo = new LocalCodingJobRepository(dir);
    const pageRepo = new LocalPageRepository(dir);
    const codingAgent = new CodingAgentService(materialRepo, objectStore);
    const dispatcher = new LocalCodingJobDispatcher(jobRepo);

    dispatcher.registerExecutor(async (job, emit) => {
      await jobRepo.updateJob(job.id, { status: 'running', stage: 'generating' });
      await emit({
        jobId: job.id,
        status: 'running',
        stage: 'generating',
        attempt: 1,
        message: 'generating',
        timestamp: new Date().toISOString(),
      });
      const payload = job.payload as { task: ComponentTask; template?: string };
      const res = await codingAgent.generate(payload.task, {
        template: payload.template,
        actor: job.createdBy,
      });
      await jobRepo.updateJob(job.id, {
        status: 'succeeded',
        stage: 'ready',
        resultVersionId: res.versionId ?? null,
        result: res as unknown as Record<string, unknown>,
      });
      await emit({
        jobId: job.id,
        status: 'succeeded',
        stage: 'ready',
        attempt: 1,
        message: 'ready',
        timestamp: new Date().toISOString(),
        resultVersionId: res.versionId,
        materialType: `design.${res.key}@${res.draftTag}`,
        bundleUrl: res.bundleUrl,
      });
    });

    const ctrl = new DesignController(
      undefined,
      codingAgent,
      undefined,
      new MemoryCacheService(),
      materialRepo,
      jobRepo,
      dispatcher,
      new GitPrService(),
    );

    const task: ComponentTask = {
      fileKey: 'demo',
      nodeId: '1:10',
      matchKey: 'search-filter',
      name: 'SearchBar',
      componentName: 'OnlineSearchBar',
      texts: ['搜索商品', '筛选'],
      properties: {},
      requirement: '搜索框与筛选标签',
      suggestedProps: [
        { key: 'placeholder', label: '搜索提示', type: 'text', sample: '搜索商品' },
      ],
      layers: [],
    };

    const accepted = (await ctrl.generate({ task, template: 'details', async: true })) as {
      accepted: boolean;
      jobId: string;
    };
    expect(accepted.accepted).toBe(true);

    const events: CodingJobProgressEvent[] = [];
    await new Promise<void>((resolve) => {
      const obs = ctrl.streamJobEvents(accepted.jobId);
      obs.subscribe({
        next: (msg) => events.push(msg.data as CodingJobProgressEvent),
        complete: () => resolve(),
      });
    });

    const job = await ctrl.getJob(accepted.jobId);
    expect(job.status).toBe('succeeded');
    expect(job.resultVersionId).toBeTruthy();

    const storedDraft = await materialRepo.getVersionById(job.resultVersionId!);
    expect(storedDraft).not.toBeNull();

    // Batch resolve remote material metadata
    const resolved = await ctrl.resolveMaterials({ types: [storedDraft!.type] });
    expect(resolved.materials[storedDraft!.type]?.bundleUrl).toContain('materials/drafts/OnlineSearchBar/');

    // Publish draft directly from registry (cloud mode avoids writing local repo files)
    process.env.STORAGE_MODE = 'cloud';
    try {
      const published = await codingAgent.publish(storedDraft!.componentKey, {
        draftVersionId: storedDraft!.id,
        actor: 'dev-bob',
      });
      expect(published.type).toBe('design.OnlineSearchBar@1');
      expect(published.bundleUrl).toContain('materials/published/OnlineSearchBar/v1.');

      // Dry-run Git PR
      const pr = await ctrl.createMaterialPr(published.versionId!);
      expect(pr.mode).toBe('dry-run');
      expect(pr.filePath).toContain('OnlineSearchBar_v1.tsx');

      // Page release blocks draft material, succeeds with published version
      const pagesService = new PagesService(pageRepo, materialRepo);
      await pagesService.createPage({
        slug: 'online-demo',
        title: '线上验收页',
        schema: {
          version: 1,
          rootId: 'root',
          nodes: {
            root: { id: 'root', type: 'PageRoot', parentId: null, childrenIds: ['n1'], props: { title: '线上验收页' } },
            n1: { id: 'n1', type: storedDraft!.type, parentId: 'root', childrenIds: [], props: { placeholder: '搜' } },
          },
        },
      });
      await expect(pagesService.publishPage('online-demo', 'ops-alice')).rejects.toThrow(
        BadRequestException,
      );

      await pagesService.saveDraft('online-demo', {
        expectedRevision: 1,
        schema: {
          version: 1,
          rootId: 'root',
          nodes: {
            root: { id: 'root', type: 'PageRoot', parentId: null, childrenIds: ['n1'], props: { title: '线上验收页' } },
            n1: { id: 'n1', type: published.type, parentId: 'root', childrenIds: [], props: { placeholder: '搜' } },
          },
        },
      });
      const release = await pagesService.publishPage('online-demo', 'ops-alice');
      expect(release.releaseNo).toBe(1);
      expect(release.materialsLock[published.type]?.bundleUrl).toBe(published.bundleUrl);
    } finally {
      delete process.env.STORAGE_MODE;
    }
  }, 30000);
});
