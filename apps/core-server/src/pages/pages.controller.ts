import { Body, Controller, Get, Inject, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { CouponsService } from '../coupons/coupons.service.js';
import { PagesService } from './pages.service.js';

@Controller('api')
export class PagesController {
  constructor(
    @Inject(PagesService) private readonly pagesService: PagesService,
    @Inject(CouponsService) private readonly couponsService: CouponsService,
  ) {}

  @Get('pages/:slug')
  async getPage(@Param('slug') slug: string) {
    return this.pagesService.getPageBySlug(slug);
  }

  @Put('pages/:slug/draft')
  async saveDraft(@Param('slug') slug: string, @Body() body: { schema: unknown }) {
    return this.pagesService.saveDraft(slug, body.schema);
  }

  @Post('pages/:slug/publish')
  async publish(
    @Param('slug') slug: string,
    @Body() body: { asGray?: boolean; grayRatio?: number },
  ) {
    return this.pagesService.publishRelease(slug, body ?? {});
  }

  @Patch('pages/:slug/gray')
  async updateGray(
    @Param('slug') slug: string,
    @Body() body: { grayReleaseId: string | null; grayRatio: number },
  ) {
    return this.pagesService.updateGrayStrategy(slug, body);
  }

  @Post('pages/:slug/rollback')
  async rollback(@Param('slug') slug: string, @Body() body: { releaseId: string }) {
    return this.pagesService.rollbackToRelease(slug, body.releaseId);
  }

  @Get('render/pointer/:slug')
  async getPointer(@Param('slug') slug: string) {
    return this.pagesService.getPagePointerMeta(slug);
  }

  @Get('render/release/:releaseId')
  async getRelease(@Param('releaseId') releaseId: string) {
    return this.pagesService.getReleaseSnapshotById(releaseId);
  }

  @Get('render/coupons/:pageId')
  async getLiveCoupons(@Param('pageId') pageId: string, @Query('uid') uid?: string) {
    return this.couponsService.getLiveCouponStates(pageId, uid);
  }

  @Get('render-target/:slug')
  async resolveRender(@Param('slug') slug: string, @Query('uid') uid?: string) {
    return this.pagesService.resolveRenderTarget(slug, uid || 'anon_visitor');
  }
}
