import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { REPO_ROOT } from '../storage/local-store.service.js';
import type { IObjectStorageService } from './interfaces.js';

function guessContentType(key: string): string {
  if (key.endsWith('.mjs') || key.endsWith('.js')) return 'application/javascript; charset=utf-8';
  if (key.endsWith('.png')) return 'image/png';
  if (key.endsWith('.jpg') || key.endsWith('.jpeg')) return 'image/jpeg';
  if (key.endsWith('.webp')) return 'image/webp';
  if (key.endsWith('.svg')) return 'image/svg+xml';
  if (key.endsWith('.json')) return 'application/json; charset=utf-8';
  return 'application/octet-stream';
}

/**
 * 本地对象存储适配器：
 * 将对象写入 storage/objects/<key>，通过 core-server HTTP 接口提供访问，便于零中间件单机联调远程 ESM 加载。
 */
export class LocalObjectStorageAdapter implements IObjectStorageService {
  private readonly rootDir: string;

  constructor(rootDir?: string) {
    this.rootDir = rootDir ?? process.env.LOCAL_OBJECTS_DIR ?? join(REPO_ROOT, 'storage/objects');
  }

  private safePath(key: string): string {
    const clean = key.replace(/^\/+/, '');
    const resolved = resolve(this.rootDir, clean);
    if (!resolved.startsWith(resolve(this.rootDir))) {
      throw new Error(`非法对象键路径: ${key}`);
    }
    return resolved;
  }

  private publicUrlFor(key: string): string {
    const base = (
      process.env.CDN_BASE_URL ||
      process.env.CORE_API_BASE ||
      `http://localhost:${process.env.CORE_SERVER_PORT || 4000}/api`
    ).replace(/\/$/, '');
    const clean = key.replace(/^\/+/, '');
    if (process.env.CDN_BASE_URL) {
      return `${base}/${clean}`;
    }
    return `${base}/materials/objects/${clean}`;
  }

  async putObject(params: {
    key: string;
    body: Buffer | string;
    contentType: string;
    cacheControl?: string;
  }): Promise<{ key: string; cdnUrl: string }> {
    const target = this.safePath(params.key);
    mkdirSync(dirname(target), { recursive: true });
    const buf = Buffer.isBuffer(params.body) ? params.body : Buffer.from(params.body, 'utf8');
    writeFileSync(target, buf);
    return {
      key: params.key.replace(/^\/+/, ''),
      cdnUrl: this.publicUrlFor(params.key),
    };
  }

  async headObject(key: string): Promise<boolean> {
    return existsSync(this.safePath(key));
  }

  readLocalObject(key: string): { buffer: Buffer; contentType: string } | null {
    const target = this.safePath(key);
    if (!existsSync(target)) return null;
    return {
      buffer: readFileSync(target),
      contentType: guessContentType(key),
    };
  }
}

/**
 * 生产 S3/OSS 兼容对象存储适配器（支持 AWS S3、阿里云 OSS、MinIO）
 */
export class S3ObjectStorageAdapter implements IObjectStorageService {
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly cdnBaseUrl: string;

  constructor(config?: {
    endpoint?: string;
    region?: string;
    bucket?: string;
    accessKeyId?: string;
    secretAccessKey?: string;
    cdnBaseUrl?: string;
    forcePathStyle?: boolean;
  }) {
    const endpoint = config?.endpoint ?? process.env.S3_ENDPOINT;
    const region = config?.region ?? process.env.S3_REGION ?? 'us-east-1';
    this.bucket = config?.bucket ?? process.env.S3_BUCKET ?? 'flash-campaign-prod';
    this.cdnBaseUrl = (
      config?.cdnBaseUrl ??
      process.env.CDN_BASE_URL ??
      `${(endpoint ?? 'https://s3.amazonaws.com').replace(/\/$/, '')}/${this.bucket}`
    ).replace(/\/$/, '');

    const accessKeyId = config?.accessKeyId ?? process.env.S3_ACCESS_KEY_ID ?? '';
    const secretAccessKey = config?.secretAccessKey ?? process.env.S3_SECRET_ACCESS_KEY ?? '';

    this.client = new S3Client({
      region,
      ...(endpoint ? { endpoint } : {}),
      forcePathStyle: config?.forcePathStyle ?? process.env.S3_FORCE_PATH_STYLE === 'true',
      // 兼容阿里云 OSS / 腾讯云 COS / MinIO：关闭 AWS SDK v3 默认附加的 CRC32 校验头，避免 400 签名错误
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      ...(accessKeyId && secretAccessKey
        ? { credentials: { accessKeyId, secretAccessKey } }
        : {}),
    });
  }

  async putObject(params: {
    key: string;
    body: Buffer | string;
    contentType: string;
    cacheControl?: string;
  }): Promise<{ key: string; cdnUrl: string }> {
    const cleanKey = params.key.replace(/^\/+/, '');
    const body = Buffer.isBuffer(params.body) ? params.body : Buffer.from(params.body, 'utf8');
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: cleanKey,
        Body: body,
        ContentType: params.contentType,
        CacheControl: params.cacheControl ?? 'public, max-age=31536000, immutable',
      }),
    );
    return {
      key: cleanKey,
      cdnUrl: `${this.cdnBaseUrl}/${cleanKey}`,
    };
  }

  async headObject(key: string): Promise<boolean> {
    try {
      await this.client.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: key.replace(/^\/+/, ''),
        }),
      );
      return true;
    } catch {
      return false;
    }
  }
}
