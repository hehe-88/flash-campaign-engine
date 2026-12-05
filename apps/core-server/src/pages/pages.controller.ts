import { Body, Controller, Delete, Get, Inject, Param, Post, Put } from '@nestjs/common';
import { PagesService } from './pages.service.js';

@Controller('api/pages')
export class PagesController {
  constructor(@Inject(PagesService) private readonly pagesService: PagesService) {}

  @Get()
  listPages() {
    return this.pagesService.listPages();
  }

  @Post()
  createPage(
    @Body() body: { slug?: string; title?: string; schema?: unknown; designMeta?: unknown },
  ) {
    return this.pagesService.createPage(body);
  }

  @Get(':slug')
  getPage(@Param('slug') slug: string) {
    return this.pagesService.getPageBySlug(slug);
  }

  @Put(':slug/draft')
  saveDraft(
    @Param('slug') slug: string,
    @Body() body: { schema?: unknown; designMeta?: unknown },
  ) {
    return this.pagesService.saveDraft(slug, body);
  }

  @Delete(':slug')
  deletePage(@Param('slug') slug: string) {
    return this.pagesService.deletePage(slug);
  }

  @Post(':slug/audit')
  auditDraft(@Param('slug') slug: string, @Body() body?: { schema?: unknown }) {
    const schema = body?.schema ?? this.pagesService.getPageBySlug(slug).draftSchema;
    return this.pagesService.auditSchema(schema);
  }
}
