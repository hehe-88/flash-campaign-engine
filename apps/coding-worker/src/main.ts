import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import {
  CODING_QUEUE_NAME,
  JOB_EVENTS_CHANNEL_PREFIX,
  LocalCodingJobRepository,
  LocalMaterialRegistryRepository,
  LocalObjectStorageAdapter,
  PostgresCodingJobRepository,
  PostgresMaterialRegistryRepository,
  PrismaSqlExecutor,
  S3ObjectStorageAdapter,
} from '@flash/core-server/ports';
import { processCodingJob } from './processor.js';

async function bootstrap() {
  const redisUrl = process.env.REDIS_URL || 'redis://127.0.0.1:6379/0';
  const isCloud = process.env.STORAGE_MODE === 'cloud';
  const concurrency = Math.max(1, Number(process.env.WORKER_CONCURRENCY ?? 3));

  const sql = isCloud ? new PrismaSqlExecutor() : undefined;
  const jobRepo = sql ? new PostgresCodingJobRepository(sql) : new LocalCodingJobRepository();
  const materialRepo = sql
    ? new PostgresMaterialRegistryRepository(sql)
    : new LocalMaterialRegistryRepository();
  const objectStorage = isCloud ? new S3ObjectStorageAdapter() : new LocalObjectStorageAdapter();
  const pubRedis = new Redis(redisUrl, { maxRetriesPerRequest: null });

  const worker = new Worker<{ jobId: string }>(
    CODING_QUEUE_NAME,
    async (bullJob) => {
      const { jobId } = bullJob.data;
      await processCodingJob(jobId, {
        jobRepo,
        materialRepo,
        objectStorage,
        emitProgress: async (evt) => {
          await pubRedis.publish(`${JOB_EVENTS_CHANNEL_PREFIX}${evt.jobId}`, JSON.stringify(evt));
        },
      });
    },
    {
      connection: { url: redisUrl },
      concurrency,
    },
  );

  worker.on('ready', () => {
    console.log(
      `[coding-worker] ready (queue=${CODING_QUEUE_NAME}, storage=${isCloud ? 'cloud' : 'local'}, sandbox=${process.env.SANDBOX_MODE ?? 'subprocess'}, concurrency=${concurrency})`,
    );
  });
  worker.on('failed', (job, err) => {
    console.error(`[coding-worker] job ${job?.id} failed:`, err);
  });

  const shutdown = async () => {
    await worker.close();
    await pubRedis.quit();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}

void bootstrap();
