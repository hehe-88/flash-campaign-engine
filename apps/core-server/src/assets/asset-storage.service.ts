import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BadRequestException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { OBJECT_STORAGE_PORT, type IObjectStorageService } from '../ports/index.js';
import { REPO_ROOT } from '../storage/local-store.service.js';

const MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
};

const EXT_TO_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
};

export interface StoredAsset {
  key: string;
  url: string;
  contentType: string;
  size: number;
}

/**
 * 零 Docker 本地静态资源存储服务：
 * 按 SHA-256 内容寻址去重写入 storage/assets/，通过 core-server /api/assets/:filename 提供 HTTP 访问。
 */
@Injectable()
export class AssetStorageService {
  private readonly assetsDir: string;

  constructor(
    @Optional() assetsDir?: string,
    @Optional() @Inject(OBJECT_STORAGE_PORT) private readonly objectStorage?: IObjectStorageService,
  ) {
    this.assetsDir =
      typeof assetsDir === 'string'
        ? assetsDir
        : (process.env.LOCAL_ASSETS_DIR ?? join(REPO_ROOT, 'storage/assets'));
  }

  isConfigured(): boolean {
    return true;
  }

  private publicUrlFor(filename: string): string {
    const base = (
      process.env.CORE_API_BASE || `http://localhost:${process.env.CORE_SERVER_PORT || 4000}/api`
    ).replace(/\/$/, '');
    return `${base}/assets/${filename}`;
  }

  async uploadBuffer(buffer: Buffer, rawContentType: string): Promise<StoredAsset> {
    const contentType = rawContentType.split(';')[0]!.trim().toLowerCase();
    const ext = MIME_TO_EXT[contentType] ?? 'bin';
    if (!MIME_TO_EXT[contentType]) {
      throw new BadRequestException(`不支持的图片格式：${contentType}`);
    }
    if (buffer.byteLength > 10 * 1024 * 1024) {
      throw new BadRequestException('单张图片不能超过 10MB');
    }
    const hash = createHash('sha256').update(buffer).digest('hex').slice(0, 32);
    const filename = `${hash}.${ext}`;

    // 云端模式（或注入了远端对象存储时）：直接去重上传至 S3/OSS + CDN
    if (this.objectStorage && process.env.STORAGE_MODE === 'cloud') {
      const objectKey = `assets/${filename}`;
      const uploaded = await this.objectStorage.putObject({
        key: objectKey,
        body: buffer,
        contentType,
        cacheControl: 'public, max-age=31536000, immutable',
      });
      return {
        key: uploaded.key,
        url: uploaded.cdnUrl,
        contentType,
        size: buffer.byteLength,
      };
    }

    mkdirSync(this.assetsDir, { recursive: true });
    const filePath = join(this.assetsDir, filename);
    if (!existsSync(filePath)) {
      writeFileSync(filePath, buffer);
    }
    return {
      key: filename,
      url: this.publicUrlFor(filename),
      contentType,
      size: buffer.byteLength,
    };
  }

  async uploadDataUrl(dataUrl: string): Promise<StoredAsset> {
    const m = /^data:(image\/[a-zA-Z0-9+.-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl.trim());
    if (!m) {
      throw new BadRequestException('无效的 Base64 Data URL 格式');
    }
    const contentType = m[1]!.toLowerCase();
    const buffer = Buffer.from(m[2]!.replace(/\s+/g, ''), 'base64');
    return this.uploadBuffer(buffer, contentType);
  }

  async mirrorRemoteImage(remoteUrl: string): Promise<StoredAsset> {
    let url: URL;
    try {
      url = new URL(remoteUrl);
    } catch {
      throw new BadRequestException('无效的远程图片 URL');
    }
    if (!['http:', 'https:'].includes(url.protocol)) {
      throw new BadRequestException('仅支持 http/https 图片地址');
    }
    const res = await fetch(remoteUrl, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) {
      throw new BadRequestException(`拉取远程图片失败（HTTP ${res.status}）`);
    }
    const contentType = res.headers.get('content-type') || 'image/png';
    const buffer = Buffer.from(await res.arrayBuffer());
    return this.uploadBuffer(buffer, contentType);
  }

  readAsset(filename: string): { buffer: Buffer; contentType: string } {
    if (!/^[a-f0-9]{16,64}\.(png|jpg|jpeg|webp|gif|svg)$/i.test(filename)) {
      throw new NotFoundException('无效的资源文件名');
    }
    const filePath = join(this.assetsDir, filename);
    if (!existsSync(filePath)) {
      throw new NotFoundException('资源文件不存在');
    }
    const ext = filename.split('.').pop()!.toLowerCase();
    return {
      buffer: readFileSync(filePath),
      contentType: EXT_TO_MIME[ext] ?? 'application/octet-stream',
    };
  }
}
