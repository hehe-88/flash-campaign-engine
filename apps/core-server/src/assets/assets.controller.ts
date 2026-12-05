import { BadRequestException, Body, Controller, Get, Inject, Param, Post, Res } from '@nestjs/common';
import { AssetStorageService } from './asset-storage.service.js';

interface HttpResponseLike {
  setHeader(name: string, value: string): void;
  send(body: Buffer): void;
}

@Controller('api/assets')
export class AssetsController {
  constructor(
    @Inject(AssetStorageService) private readonly storage: AssetStorageService,
  ) {}

  @Post('upload')
  async upload(@Body() body: { dataUrl?: string; remoteUrl?: string }) {
    if (typeof body?.dataUrl === 'string' && body.dataUrl.trim()) {
      return this.storage.uploadDataUrl(body.dataUrl);
    }
    if (typeof body?.remoteUrl === 'string' && body.remoteUrl.trim()) {
      return this.storage.mirrorRemoteImage(body.remoteUrl);
    }
    throw new BadRequestException('请提供 dataUrl 或 remoteUrl');
  }

  @Get(':filename')
  getFile(@Param('filename') filename: string, @Res() res: HttpResponseLike) {
    const { buffer, contentType } = this.storage.readAsset(filename);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.send(buffer);
  }
}
