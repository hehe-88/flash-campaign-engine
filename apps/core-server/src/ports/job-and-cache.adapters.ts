import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import type {
  CodingAttemptTrace,
  CodingJobProgressEvent,
  CodingJobRecord,
  CodingJobStage,
  CodingJobStatus,
  CodingJobType,
  CodingVerificationReport,
  ComponentTask,
} from '@flash/schema-protocol';
import { REPO_ROOT } from '../storage/local-store.service.js';
import type {
  ICacheService,
  ICodingJobDispatcher,
  ICodingJobRepository,
} from './interfaces.js';
import type { ISqlExecutor } from './sql-client.js';

export const CODING_QUEUE_NAME = 'flash-coding-jobs';
export const JOB_EVENTS_CHANNEL_PREFIX = 'flash:job:events:';

/**
 * 内存缓存实现（本地单机模式）
 */
export class MemoryCacheService implements ICacheService {
  private readonly store = new Map<string, { value: unknown; expiresAt: number }>();

  async get<T>(key: string): Promise<T | null> {
    const hit = this.store.get(key);
    if (!hit) return null;
    if (hit.expiresAt <= Date.now()) {
      this.store.delete(key);
      return null;
    }
    return hit.value as T;
  }

  async set<T>(key: string, value: T, ttlSeconds: number): Promise<void> {
    this.store.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
  }

  async del(key: string): Promise<void> {
    this.store.delete(key);
  }
}

/**
 * 生产 Redis 共享缓存实现（跨副本共享 Figma 缓存等）
 */
export class RedisCacheService implements ICacheService {
  constructor(private readonly redis: Redis) {}

  async get<T>(key: string): Promise<T | null> {
    const raw = await this.redis.get(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  async set<T>(key: string, value: T, ttlSeconds: number): Promise<void> {
    await this.redis.set(key, JSON.stringify(value), 'EX', Math.max(1, Math.floor(ttlSeconds)));
  }

  async del(key: string): Promise<void> {
    await this.redis.del(key);
  }
}

/**
 * 本地文件版异步任务仓库
 */
export class LocalCodingJobRepository implements ICodingJobRepository {
  private readonly filePath: string;

  constructor(dataDir?: string) {
    const dir = dataDir ?? process.env.LOCAL_DATA_DIR ?? join(REPO_ROOT, 'storage/data');
    this.filePath = join(dir, 'coding-jobs.json');
  }

  private readAll(): CodingJobRecord[] {
    if (!existsSync(this.filePath)) return [];
    try {
      return JSON.parse(readFileSync(this.filePath, 'utf8')) as CodingJobRecord[];
    } catch {
      return [];
    }
  }

  private writeAll(jobs: CodingJobRecord[]): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${randomUUID().slice(0, 8)}.tmp`;
    writeFileSync(tmp, JSON.stringify(jobs.slice(0, 200), null, 2), 'utf8');
    renameSync(tmp, this.filePath);
  }

  async createJob(input: {
    jobType: CodingJobType;
    componentKey: string;
    payload: Record<string, unknown>;
    createdBy: string;
  }): Promise<CodingJobRecord> {
    const jobs = this.readAll();
    const now = new Date().toISOString();
    const job: CodingJobRecord = {
      id: randomUUID(),
      jobType: input.jobType,
      status: 'queued',
      stage: 'queued',
      componentKey: input.componentKey,
      payload: input.payload,
      resultVersionId: null,
      result: null,
      traces: [],
      verification: null,
      modelName: null,
      attempts: 0,
      totalMs: null,
      errorMessage: null,
      createdBy: input.createdBy,
      createdAt: now,
      updatedAt: now,
    };
    jobs.unshift(job);
    this.writeAll(jobs);
    return job;
  }

  async getJob(jobId: string): Promise<CodingJobRecord | null> {
    return this.readAll().find((j) => j.id === jobId) ?? null;
  }

  async listJobs(limit = 50): Promise<CodingJobRecord[]> {
    return this.readAll().slice(0, limit);
  }

  async updateJob(
    jobId: string,
    patch: {
      status?: CodingJobStatus;
      stage?: CodingJobStage;
      resultVersionId?: string | null;
      result?: Record<string, unknown> | null;
      traces?: CodingAttemptTrace[];
      verification?: CodingVerificationReport | null;
      modelName?: string | null;
      attempts?: number;
      totalMs?: number | null;
      errorMessage?: string | null;
    },
  ): Promise<CodingJobRecord | null> {
    const jobs = this.readAll();
    const idx = jobs.findIndex((j) => j.id === jobId);
    if (idx < 0) return null;
    const current = jobs[idx]!;
    const updated: CodingJobRecord = {
      ...current,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    jobs[idx] = updated;
    this.writeAll(jobs);
    return updated;
  }
}

interface PgJobRow {
  id: string;
  job_type: CodingJobType;
  status: CodingJobStatus;
  stage: CodingJobStage;
  component_key: string;
  payload_json: Record<string, unknown>;
  result_version_id: string | null;
  result_json: Record<string, unknown> | null;
  traces_json: CodingAttemptTrace[];
  verification_json: CodingVerificationReport | null;
  model_name: string | null;
  attempts: number;
  total_ms: number | null;
  error_message: string | null;
  created_by: string;
  created_at: Date | string;
  updated_at: Date | string;
}

function mapJobRow(row: PgJobRow): CodingJobRecord {
  return {
    id: row.id,
    jobType: row.job_type,
    status: row.status,
    stage: row.stage,
    componentKey: row.component_key,
    payload: row.payload_json,
    resultVersionId: row.result_version_id,
    result: row.result_json,
    traces: row.traces_json ?? [],
    verification: row.verification_json,
    modelName: row.model_name,
    attempts: row.attempts ?? 0,
    totalMs: row.total_ms,
    errorMessage: row.error_message,
    createdBy: row.created_by,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

/**
 * 生产 PostgreSQL 异步任务仓库实现
 */
export class PostgresCodingJobRepository implements ICodingJobRepository {
  constructor(private readonly sql: ISqlExecutor) {}

  async createJob(input: {
    jobType: CodingJobType;
    componentKey: string;
    payload: Record<string, unknown>;
    createdBy: string;
  }): Promise<CodingJobRecord> {
    const rows = await this.sql.query<PgJobRow>(
      `INSERT INTO coding_jobs (job_type, status, stage, component_key, payload_json, created_by)
       VALUES ($1, 'queued', 'queued', $2, $3::jsonb, $4)
       RETURNING id, job_type, status, stage, component_key, payload_json, result_version_id,
                 result_json, traces_json, verification_json, model_name, attempts, total_ms,
                 error_message, created_by, created_at, updated_at`,
      [input.jobType, input.componentKey, JSON.stringify(input.payload), input.createdBy],
    );
    return mapJobRow(rows[0]!);
  }

  async getJob(jobId: string): Promise<CodingJobRecord | null> {
    const rows = await this.sql.query<PgJobRow>(
      `SELECT id, job_type, status, stage, component_key, payload_json, result_version_id,
              result_json, traces_json, verification_json, model_name, attempts, total_ms,
              error_message, created_by, created_at, updated_at
       FROM coding_jobs WHERE id = $1::uuid LIMIT 1`,
      [jobId],
    );
    return rows[0] ? mapJobRow(rows[0]) : null;
  }

  async listJobs(limit = 50): Promise<CodingJobRecord[]> {
    const rows = await this.sql.query<PgJobRow>(
      `SELECT id, job_type, status, stage, component_key, payload_json, result_version_id,
              result_json, traces_json, verification_json, model_name, attempts, total_ms,
              error_message, created_by, created_at, updated_at
       FROM coding_jobs ORDER BY created_at DESC LIMIT $1`,
      [Math.max(1, Math.min(200, limit))],
    );
    return rows.map(mapJobRow);
  }

  async updateJob(
    jobId: string,
    patch: {
      status?: CodingJobStatus;
      stage?: CodingJobStage;
      resultVersionId?: string | null;
      result?: Record<string, unknown> | null;
      traces?: CodingAttemptTrace[];
      verification?: CodingVerificationReport | null;
      modelName?: string | null;
      attempts?: number;
      totalMs?: number | null;
      errorMessage?: string | null;
    },
  ): Promise<CodingJobRecord | null> {
    const current = await this.getJob(jobId);
    if (!current) return null;
    const rows = await this.sql.query<PgJobRow>(
      `UPDATE coding_jobs
       SET status = $2,
           stage = $3,
           result_version_id = $4::uuid,
           result_json = $5::jsonb,
           traces_json = $6::jsonb,
           verification_json = $7::jsonb,
           model_name = $8,
           attempts = $9,
           total_ms = $10,
           error_message = $11,
           updated_at = now()
       WHERE id = $1::uuid
       RETURNING id, job_type, status, stage, component_key, payload_json, result_version_id,
                 result_json, traces_json, verification_json, model_name, attempts, total_ms,
                 error_message, created_by, created_at, updated_at`,
      [
        jobId,
        patch.status ?? current.status,
        patch.stage ?? current.stage,
        patch.resultVersionId !== undefined ? patch.resultVersionId : current.resultVersionId ?? null,
        patch.result !== undefined
          ? patch.result !== null
            ? JSON.stringify(patch.result)
            : null
          : current.result
            ? JSON.stringify(current.result)
            : null,
        JSON.stringify(patch.traces ?? current.traces),
        patch.verification !== undefined
          ? patch.verification !== null
            ? JSON.stringify(patch.verification)
            : null
          : current.verification
            ? JSON.stringify(current.verification)
            : null,
        patch.modelName !== undefined ? patch.modelName : current.modelName ?? null,
        patch.attempts ?? current.attempts,
        patch.totalMs !== undefined ? patch.totalMs : current.totalMs ?? null,
        patch.errorMessage !== undefined ? patch.errorMessage : current.errorMessage ?? null,
      ],
    );
    return rows[0] ? mapJobRow(rows[0]) : null;
  }
}

export type LocalJobExecutor = (
  job: CodingJobRecord,
  emit: (event: CodingJobProgressEvent) => Promise<void>,
) => Promise<void>;

/**
 * 本地内存异步调度器（无需 Redis 即可跑通 202 + SSE 异步进度全链路）
 */
export class LocalCodingJobDispatcher implements ICodingJobDispatcher {
  private readonly bus = new EventEmitter();
  private executor?: LocalJobExecutor;

  constructor(private readonly jobRepo: ICodingJobRepository) {
    this.bus.setMaxListeners(200);
  }

  registerExecutor(executor: LocalJobExecutor): void {
    this.executor = executor;
  }

  async enqueueGenerate(
    task: ComponentTask,
    actor: string,
    opts?: { template?: string },
  ): Promise<CodingJobRecord> {
    const job = await this.jobRepo.createJob({
      jobType: 'generate_draft',
      componentKey: task.componentName ?? task.name,
      payload: { task, template: opts?.template },
      createdBy: actor,
    });
    this.scheduleLocal(job);
    return job;
  }

  async enqueuePublish(
    input: { target?: string; draftVersionId?: string; editedSource?: string },
    actor: string,
  ): Promise<CodingJobRecord> {
    const job = await this.jobRepo.createJob({
      jobType: 'publish_material',
      componentKey: input.target ?? input.draftVersionId ?? 'Component',
      payload: input as Record<string, unknown>,
      createdBy: actor,
    });
    this.scheduleLocal(job);
    return job;
  }

  private scheduleLocal(job: CodingJobRecord): void {
    if (!this.executor) return;
    const exec = this.executor;
    setImmediate(() => {
      void exec(job, (evt) => this.publishProgress(evt));
    });
  }

  async publishProgress(event: CodingJobProgressEvent): Promise<void> {
    this.bus.emit(event.jobId, event);
  }

  subscribeProgress(
    jobId: string,
    listener: (event: CodingJobProgressEvent) => void,
  ): () => void {
    this.bus.on(jobId, listener);
    return () => {
      this.bus.off(jobId, listener);
    };
  }
}

/**
 * 生产 BullMQ + Redis Pub/Sub 跨副本任务调度器
 */
export class BullMqCodingJobDispatcher implements ICodingJobDispatcher {
  private readonly queue: Queue;
  private readonly pubRedis: Redis;
  private readonly subRedis: Redis;
  private readonly bus = new EventEmitter();

  constructor(
    private readonly jobRepo: ICodingJobRepository,
    redisUrl: string,
  ) {
    this.bus.setMaxListeners(500);
    this.pubRedis = new Redis(redisUrl, { maxRetriesPerRequest: null });
    this.subRedis = new Redis(redisUrl, { maxRetriesPerRequest: null });
    this.queue = new Queue(CODING_QUEUE_NAME, {
      connection: { url: redisUrl },
      defaultJobOptions: {
        attempts: 1,
        removeOnComplete: 500,
        removeOnFail: 500,
      },
    });

    this.subRedis.on('message', (channel: string, raw: string) => {
      if (!channel.startsWith(JOB_EVENTS_CHANNEL_PREFIX)) return;
      const jobId = channel.slice(JOB_EVENTS_CHANNEL_PREFIX.length);
      try {
        const evt = JSON.parse(raw) as CodingJobProgressEvent;
        this.bus.emit(jobId, evt);
      } catch {
        // ignore malformed event
      }
    });
  }

  async enqueueGenerate(
    task: ComponentTask,
    actor: string,
    opts?: { template?: string },
  ): Promise<CodingJobRecord> {
    const job = await this.jobRepo.createJob({
      jobType: 'generate_draft',
      componentKey: task.componentName ?? task.name,
      payload: { task, template: opts?.template },
      createdBy: actor,
    });
    await this.queue.add('generate_draft', { jobId: job.id }, { jobId: job.id });
    return job;
  }

  async enqueuePublish(
    input: { target?: string; draftVersionId?: string; editedSource?: string },
    actor: string,
  ): Promise<CodingJobRecord> {
    const job = await this.jobRepo.createJob({
      jobType: 'publish_material',
      componentKey: input.target ?? input.draftVersionId ?? 'Component',
      payload: input as Record<string, unknown>,
      createdBy: actor,
    });
    await this.queue.add('publish_material', { jobId: job.id }, { jobId: job.id });
    return job;
  }

  async publishProgress(event: CodingJobProgressEvent): Promise<void> {
    await this.pubRedis.publish(
      `${JOB_EVENTS_CHANNEL_PREFIX}${event.jobId}`,
      JSON.stringify(event),
    );
  }

  subscribeProgress(
    jobId: string,
    listener: (event: CodingJobProgressEvent) => void,
  ): () => void {
    const channel = `${JOB_EVENTS_CHANNEL_PREFIX}${jobId}`;
    this.bus.on(jobId, listener);
    void this.subRedis.subscribe(channel);
    return () => {
      this.bus.off(jobId, listener);
      if (this.bus.listenerCount(jobId) === 0) {
        void this.subRedis.unsubscribe(channel);
      }
    };
  }
}
