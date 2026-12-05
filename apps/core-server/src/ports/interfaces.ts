import type {
  CodingAttemptTrace,
  CodingJobProgressEvent,
  CodingJobRecord,
  CodingJobStage,
  CodingJobStatus,
  CodingJobType,
  CodingVerificationReport,
  ComponentTask,
  DesignContract,
  MaterialLockEntry,
  MaterialVersionStatus,
  PageReleaseSnapshot,
  RemoteMaterialMeta,
  WirePageData,
} from '@flash/schema-protocol';

export const MATERIAL_REGISTRY_PORT = Symbol('MATERIAL_REGISTRY_PORT');
export const OBJECT_STORAGE_PORT = Symbol('OBJECT_STORAGE_PORT');
export const PAGE_REPOSITORY_PORT = Symbol('PAGE_REPOSITORY_PORT');
export const CODING_JOB_REPOSITORY_PORT = Symbol('CODING_JOB_REPOSITORY_PORT');
export const CODING_JOB_DISPATCHER_PORT = Symbol('CODING_JOB_DISPATCHER_PORT');
export const CACHE_SERVICE_PORT = Symbol('CACHE_SERVICE_PORT');

export interface StoredMaterialVersion {
  id: string;
  type: string;
  componentKey: string;
  version: number | null;
  draftTag: string | null;
  status: MaterialVersionStatus;
  baseType?: string | null;
  manifest: DesignContract;
  sourceCode: string;
  bundleUrl: string;
  bundleIntegrity: string;
  verification: CodingVerificationReport;
  editDiffRatio: number;
  embedding?: number[] | null;
  createdBy: string;
  publishedBy?: string | null;
  createdAt: string;
  publishedAt?: string | null;
}

export interface CreateDraftVersionInput {
  componentKey: string;
  draftTag: string;
  baseType?: string;
  manifest: DesignContract;
  sourceCode: string;
  bundleUrl: string;
  bundleIntegrity: string;
  verification: CodingVerificationReport;
  embedding?: number[];
  createdBy: string;
}

export interface PromoteDraftInput {
  componentKey: string;
  expectedVersion?: number;
  manifest: DesignContract;
  sourceCode: string;
  bundleUrl: string;
  bundleIntegrity: string;
  verification: CodingVerificationReport;
  editDiffRatio: number;
  embedding?: number[];
  publishedBy: string;
}

export interface IMaterialRegistryRepository {
  listVersions(query?: {
    status?: MaterialVersionStatus;
    componentKey?: string;
    limit?: number;
  }): Promise<StoredMaterialVersion[]>;
  searchSimilarPublished(
    queryText: string,
    topK: number,
    queryEmbedding?: number[],
  ): Promise<StoredMaterialVersion[]>;
  getVersionById(id: string): Promise<StoredMaterialVersion | null>;
  getVersionByType(materialType: string): Promise<StoredMaterialVersion | null>;
  getVersionsByTypes(materialTypes: string[]): Promise<Record<string, RemoteMaterialMeta>>;
  getLatestPublishedVersionNumber(componentKey: string): Promise<number>;
  createDraftVersion(input: CreateDraftVersionInput): Promise<StoredMaterialVersion>;
  promoteToPublished(input: PromoteDraftInput): Promise<StoredMaterialVersion>;
}

export interface IObjectStorageService {
  putObject(params: {
    key: string;
    body: Buffer | string;
    contentType: string;
    cacheControl?: string;
  }): Promise<{ key: string; cdnUrl: string }>;
  headObject(key: string): Promise<boolean>;
  readLocalObject?(key: string): { buffer: Buffer; contentType: string } | null;
}

export interface StoredPageRecord {
  id: string;
  slug: string;
  title: string;
  draftSchema: unknown;
  designMeta: unknown | null;
  liveReleaseId: string | null;
  revision: number;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface IPageRepository {
  listPages(): Promise<StoredPageRecord[]>;
  getBySlug(slug: string): Promise<StoredPageRecord | null>;
  createPage(input: {
    slug: string;
    title: string;
    draftSchema: unknown;
    designMeta?: unknown;
    actor: string;
  }): Promise<StoredPageRecord>;
  updatePageDraft(
    slug: string,
    patch: { title?: string; draftSchema?: unknown; designMeta?: unknown; expectedRevision?: number },
    actor: string,
  ): Promise<StoredPageRecord | null>;
  deletePage(slug: string): Promise<boolean>;
  createReleaseSnapshot(input: {
    slug: string;
    schemaSnapshot: WirePageData;
    materialsLock: Record<string, MaterialLockEntry>;
    publishedBy: string;
  }): Promise<PageReleaseSnapshot>;
  getLiveRelease(slug: string): Promise<PageReleaseSnapshot | null>;
  listReleases(slug: string): Promise<PageReleaseSnapshot[]>;
}

export interface ICodingJobRepository {
  createJob(input: {
    jobType: CodingJobType;
    componentKey: string;
    payload: Record<string, unknown>;
    createdBy: string;
  }): Promise<CodingJobRecord>;
  getJob(jobId: string): Promise<CodingJobRecord | null>;
  listJobs(limit?: number): Promise<CodingJobRecord[]>;
  updateJob(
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
  ): Promise<CodingJobRecord | null>;
}

export interface ICodingJobDispatcher {
  enqueueGenerate(
    task: ComponentTask,
    actor: string,
    opts?: { template?: string },
  ): Promise<CodingJobRecord>;
  enqueuePublish(
    input: { target?: string; draftVersionId?: string; editedSource?: string },
    actor: string,
  ): Promise<CodingJobRecord>;
  publishProgress(event: CodingJobProgressEvent): Promise<void>;
  subscribeProgress(
    jobId: string,
    listener: (event: CodingJobProgressEvent) => void,
  ): () => void;
}

export interface ICacheService {
  get<T>(key: string): Promise<T | null>;
  set<T>(key: string, value: T, ttlSeconds: number): Promise<void>;
  del(key: string): Promise<void>;
}
