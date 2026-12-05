import { Controller, Get, Module } from '@nestjs/common';
import { Redis } from 'ioredis';
import { AssetStorageService } from './assets/asset-storage.service.js';
import { AssetsController } from './assets/assets.controller.js';
import { AuthRbacGuard } from './auth/auth.guard.js';
import { CodingAgentService } from './design/coding-agent.service.js';
import { DesignController } from './design/design.controller.js';
import { GitPrService } from './design/git-pr.service.js';
import { MaterialObjectsController } from './design/materials-objects.controller.js';
import { EvalsController } from './evals/evals.controller.js';
import { EvalsService } from './evals/evals.service.js';
import { PagesController } from './pages/pages.controller.js';
import { PagesService } from './pages/pages.service.js';
import {
  BullMqCodingJobDispatcher,
  CACHE_SERVICE_PORT,
  CODING_JOB_DISPATCHER_PORT,
  CODING_JOB_REPOSITORY_PORT,
  LocalCodingJobDispatcher,
  LocalCodingJobRepository,
  LocalMaterialRegistryRepository,
  LocalObjectStorageAdapter,
  LocalPageRepository,
  MATERIAL_REGISTRY_PORT,
  MemoryCacheService,
  OBJECT_STORAGE_PORT,
  PAGE_REPOSITORY_PORT,
  PostgresCodingJobRepository,
  PostgresMaterialRegistryRepository,
  PostgresPageRepository,
  PrismaSqlExecutor,
  RedisCacheService,
  S3ObjectStorageAdapter,
  type ICodingJobRepository,
} from './ports/index.js';
import { LocalStoreService } from './storage/local-store.service.js';

@Controller('api/health')
class HealthController {
  @Get()
  health() {
    return {
      ok: true,
      storageMode: process.env.STORAGE_MODE ?? 'local',
      executionMode: process.env.EXECUTION_MODE ?? 'local',
      authMode: process.env.AUTH_MODE ?? 'local-bypass',
      timestamp: new Date().toISOString(),
    };
  }
}

const isCloudStorage = () => process.env.STORAGE_MODE === 'cloud';
const isQueueExecution = () => process.env.EXECUTION_MODE === 'queue';

@Module({
  controllers: [
    HealthController,
    DesignController,
    MaterialObjectsController,
    PagesController,
    AssetsController,
    EvalsController,
  ],
  providers: [
    AuthRbacGuard,
    LocalStoreService,
    GitPrService,
    {
      provide: PrismaSqlExecutor,
      useFactory: () => new PrismaSqlExecutor(),
    },
    {
      provide: OBJECT_STORAGE_PORT,
      useFactory: () =>
        isCloudStorage() ? new S3ObjectStorageAdapter() : new LocalObjectStorageAdapter(),
    },
    {
      provide: MATERIAL_REGISTRY_PORT,
      inject: [PrismaSqlExecutor],
      useFactory: (sql: PrismaSqlExecutor) =>
        isCloudStorage()
          ? new PostgresMaterialRegistryRepository(sql)
          : new LocalMaterialRegistryRepository(),
    },
    {
      provide: PAGE_REPOSITORY_PORT,
      inject: [PrismaSqlExecutor],
      useFactory: (sql: PrismaSqlExecutor) =>
        isCloudStorage() ? new PostgresPageRepository(sql) : new LocalPageRepository(),
    },
    {
      provide: CODING_JOB_REPOSITORY_PORT,
      inject: [PrismaSqlExecutor],
      useFactory: (sql: PrismaSqlExecutor) =>
        isCloudStorage() ? new PostgresCodingJobRepository(sql) : new LocalCodingJobRepository(),
    },
    {
      provide: CACHE_SERVICE_PORT,
      useFactory: () => {
        const redisUrl = process.env.REDIS_URL;
        if ((isCloudStorage() || isQueueExecution()) && redisUrl) {
          return new RedisCacheService(new Redis(redisUrl, { maxRetriesPerRequest: null }));
        }
        return new MemoryCacheService();
      },
    },
    AssetStorageService,
    CodingAgentService,
    {
      provide: CODING_JOB_DISPATCHER_PORT,
      inject: [CODING_JOB_REPOSITORY_PORT, CodingAgentService],
      useFactory: (jobRepo: ICodingJobRepository, codingAgent: CodingAgentService) => {
        const redisUrl = process.env.REDIS_URL;
        if (isQueueExecution() && redisUrl) {
          return new BullMqCodingJobDispatcher(jobRepo, redisUrl);
        }
        const dispatcher = new LocalCodingJobDispatcher(jobRepo);
        dispatcher.registerExecutor(async (job, emit) => {
          const startedAt = Date.now();
          await jobRepo.updateJob(job.id, { status: 'running', stage: 'generating' });
          await emit({
            jobId: job.id,
            status: 'running',
            stage: 'generating',
            attempt: 1,
            message: job.jobType === 'generate_draft' ? '正在执行组件生成与四重门禁校验' : '正在复验并发布正式组件',
            timestamp: new Date().toISOString(),
          });
          try {
            if (job.jobType === 'generate_draft') {
              const payload = job.payload as { task: unknown; template?: string };
              const res = await codingAgent.generate(payload.task, {
                template: payload.template,
                actor: job.createdBy,
              });
              await jobRepo.updateJob(job.id, {
                status: 'succeeded',
                stage: 'ready',
                resultVersionId: res.versionId ?? null,
                result: res as unknown as Record<string, unknown>,
                traces: res.traces,
                verification: res.verification,
                modelName: res.model,
                attempts: res.attempts,
                totalMs: Date.now() - startedAt,
              });
              await emit({
                jobId: job.id,
                status: 'succeeded',
                stage: 'ready',
                attempt: res.attempts,
                message: `草稿组件 ${res.key} 已就绪`,
                timestamp: new Date().toISOString(),
                resultVersionId: res.versionId,
                materialType: res.draftType,
                bundleUrl: res.bundleUrl,
              });
            } else if (job.jobType === 'publish_material') {
              const payload = job.payload as {
                target?: string;
                draftVersionId?: string;
                editedSource?: string;
              };
              const res = await codingAgent.publish(
                payload.target ?? payload.draftVersionId ?? '',
                {
                  draftVersionId: payload.draftVersionId,
                  editedSource: payload.editedSource,
                  actor: job.createdBy,
                },
              );
              await jobRepo.updateJob(job.id, {
                status: 'succeeded',
                stage: 'ready',
                resultVersionId: res.versionId ?? null,
                result: res as unknown as Record<string, unknown>,
                verification: res.verification,
                modelName: res.model,
                attempts: res.attempts,
                totalMs: Date.now() - startedAt,
              });
              await emit({
                jobId: job.id,
                status: 'succeeded',
                stage: 'ready',
                attempt: res.attempts,
                message: `正式组件 ${res.type} 发布成功`,
                timestamp: new Date().toISOString(),
                resultVersionId: res.versionId,
                materialType: res.type,
                bundleUrl: res.bundleUrl,
              });
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            await jobRepo.updateJob(job.id, {
              status: 'failed',
              stage: 'failed',
              errorMessage: msg,
              totalMs: Date.now() - startedAt,
            });
            await emit({
              jobId: job.id,
              status: 'failed',
              stage: 'failed',
              message: msg,
              diagnostic: msg,
              timestamp: new Date().toISOString(),
            });
          }
        });
        return dispatcher;
      },
    },
    PagesService,
    EvalsService,
  ],
})
export class AppModule {}
