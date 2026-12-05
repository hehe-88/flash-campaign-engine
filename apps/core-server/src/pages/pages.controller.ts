import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthRbacGuard, Roles, type AuthenticatedRequest } from '../auth/auth.guard.js';
import { PagesService } from './pages.service.js';

@Controller('api/pages')
export class PagesController {
  constructor(@Inject(PagesService) private readonly pagesService: PagesService) {}

  @UseGuards(AuthRbacGuard)
  @Roles('ops', 'developer', 'admin')
  @Get()
  listPages() {
    return this.pagesService.listPages();
  }

  @UseGuards(AuthRbacGuard)
  @Roles('ops', 'developer', 'admin')
  @Post()
  createPage(
    @Body() body: { slug?: string; title?: string; schema?: unknown; designMeta?: unknown },
    @Req() req?: AuthenticatedRequest,
  ) {
    return this.pagesService.createPage(body, req?.user?.sub ?? 'local-user');
  }

  /**
   * C 端公开读取接口：返回已锁定的不可变线上快照（无需后台登录态）
   */
  @Get(':slug/live')
  getLiveRelease(@Param('slug') slug: string) {
    return this.pagesService.getLiveRelease(slug);
  }

  @UseGuards(AuthRbacGuard)
  @Roles('ops', 'developer', 'admin')
  @Get(':slug/releases')
  listReleases(@Param('slug') slug: string) {
    return this.pagesService.listReleases(slug);
  }

  @UseGuards(AuthRbacGuard)
  @Roles('ops', 'developer', 'admin')
  @Get(':slug')
  getPage(@Param('slug') slug: string) {
    return this.pagesService.getPageBySlug(slug);
  }

  @UseGuards(AuthRbacGuard)
  @Roles('ops', 'developer', 'admin')
  @Put(':slug/draft')
  saveDraft(
    @Param('slug') slug: string,
    @Body() body: { schema?: unknown; designMeta?: unknown; expectedRevision?: number },
    @Req() req?: AuthenticatedRequest,
  ) {
    return this.pagesService.saveDraft(slug, body, req?.user?.sub ?? 'local-user');
  }

  @UseGuards(AuthRbacGuard)
  @Roles('ops', 'developer', 'admin')
  @Delete(':slug')
  deletePage(@Param('slug') slug: string) {
    return this.pagesService.deletePage(slug);
  }

  @UseGuards(AuthRbacGuard)
  @Roles('ops', 'developer', 'admin')
  @Post(':slug/audit')
  async auditDraft(@Param('slug') slug: string, @Body() body?: { schema?: unknown }) {
    const schema = body?.schema ?? (await this.pagesService.getPageBySlug(slug)).draftSchema;
    return this.pagesService.auditSchema(schema);
  }

  @UseGuards(AuthRbacGuard)
  @Roles('ops', 'developer', 'admin')
  @Post(':slug/publish')
  publishPage(@Param('slug') slug: string, @Req() req?: AuthenticatedRequest) {
    return this.pagesService.publishPage(slug, req?.user?.sub ?? 'local-user');
  }
}
