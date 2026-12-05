import { Controller, Get, Inject, NotFoundException, Optional, Req, Res } from '@nestjs/common';
import {
  LocalObjectStorageAdapter,
  OBJECT_STORAGE_PORT,
  type IObjectStorageService,
} from '../ports/index.js';

interface MinimalRequest {
  path: string;
}

interface MinimalResponse {
  setHeader(name: string, value: string): void;
  send(body: Buffer): void;
}

/**
 * 本地对象存储静态分发控制器（模拟生产 OSS/CDN）：
 * 用于 STORAGE_MODE=local 时直接通过 HTTP ESM 方式向预览沙箱分发 .mjs 远程组件与切图。
 */
@Controller('api/materials/objects')
export class MaterialObjectsController {
  private readonly storage: IObjectStorageService;

  constructor(
    @Optional()
    @Inject(OBJECT_STORAGE_PORT)
    storage?: IObjectStorageService,
  ) {
    this.storage = storage ?? new LocalObjectStorageAdapter();
  }

  @Get('*')
  serveObject(@Req() req: MinimalRequest, @Res() res: MinimalResponse) {
    const prefix = '/api/materials/objects/';
    const rawPath = req.path.startsWith(prefix) ? req.path.slice(prefix.length) : '';
    const key = decodeURIComponent(rawPath);
    if (!key || !this.storage.readLocalObject) {
      throw new NotFoundException('对象不存在或已切至外部 CDN');
    }

    let obj: { buffer: Buffer; contentType: string } | null;
    try {
      obj = this.storage.readLocalObject(key);
    } catch {
      throw new NotFoundException('非法对象路径');
    }
    if (!obj) {
      throw new NotFoundException(`未找到对象: ${key}`);
    }

    res.setHeader('Content-Type', obj.contentType);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('Access-Control-Allow-Origin', process.env.PREVIEW_SANDBOX_ORIGIN || '*');
    res.send(obj.buffer);
  }
}
