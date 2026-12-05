import { PageSchema, type PageData } from '@flash/schema-protocol';
import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { LocalStoreService, type LocalPageRecord } from '../storage/local-store.service.js';

export interface PageAuditIssue {
  severity: 'error' | 'warning';
  nodeId: string;
  nodeType: string;
  message: string;
  suggestion?: string;
}

@Injectable()
export class PagesService {
  constructor(@Inject(LocalStoreService) private readonly store: LocalStoreService) {}

  private normalizeSlug(raw: string): string {
    const cleaned = raw
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48);
    return cleaned || 'design';
  }

  private generateUniqueSlug(title: string, requestedSlug?: string): string {
    const base = this.normalizeSlug(requestedSlug || title);
    if (!this.store.getPageBySlug(base)) return base;
    for (let i = 0; i < 6; i++) {
      const candidate = `${base}-${Date.now().toString(36).slice(-4)}${i ? i : ''}`;
      if (!this.store.getPageBySlug(candidate)) return candidate;
    }
    return `${base}-${Math.random().toString(36).slice(2, 7)}`;
  }

  listPages() {
    return this.store.listPages().map((p) => {
      const meta = (p.designMeta ?? null) as { analysis?: { components?: unknown[] } } | null;
      return {
        id: p.id,
        slug: p.slug,
        title: p.title,
        componentCount: meta?.analysis?.components?.length ?? 0,
        updatedAt: p.updatedAt,
      };
    });
  }

  getPageBySlug(slug: string): LocalPageRecord {
    const page = this.store.getPageBySlug(slug);
    if (!page) {
      throw new NotFoundException(`未找到设计会话 "${slug}"`);
    }
    return page;
  }

  createPage(body: { slug?: string; title?: string; schema?: unknown; designMeta?: unknown }) {
    const parsed = PageSchema.safeParse(body.schema);
    if (!parsed.success) {
      throw new BadRequestException({
        message: '页面 Schema 校验未通过',
        issues: parsed.error.issues,
      });
    }
    const rootTitle = (parsed.data.nodes[parsed.data.rootId]?.props as { title?: string })?.title;
    const title = (body.title?.trim() || rootTitle || '未命名设计稿').slice(0, 128);
    const slug = this.generateUniqueSlug(title, body.slug);
    return this.store.createPage({
      slug,
      title,
      draftSchema: parsed.data,
      designMeta: body.designMeta ?? null,
    });
  }

  saveDraft(slug: string, body: { schema?: unknown; designMeta?: unknown }) {
    const existing = this.getPageBySlug(slug);
    const parsed = PageSchema.safeParse(body.schema);
    if (!parsed.success) {
      throw new BadRequestException({
        message: '草稿 Schema 校验未通过',
        issues: parsed.error.issues,
      });
    }
    const rootTitle = (parsed.data.nodes[parsed.data.rootId]?.props as { title?: string })?.title;
    const updated = this.store.updatePage(slug, {
      title: (rootTitle || existing.title).slice(0, 128),
      draftSchema: parsed.data,
      ...(body.designMeta !== undefined ? { designMeta: body.designMeta } : {}),
    });
    if (!updated) throw new NotFoundException(`未找到设计会话 "${slug}"`);
    return updated;
  }

  deletePage(slug: string) {
    if (!this.store.deletePage(slug)) {
      throw new NotFoundException(`未找到设计会话 "${slug}"`);
    }
    return { deleted: true, slug };
  }

  auditSchema(rawSchema: unknown) {
    const parsed = PageSchema.safeParse(rawSchema);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Schema 校验失败',
        issues: parsed.error.issues,
      });
    }
    const schema: PageData = parsed.data;
    const issues: PageAuditIssue[] = [];

    for (const node of Object.values(schema.nodes)) {
      if (node.type.startsWith('design.') && node.type.endsWith('@dev')) {
        issues.push({
          severity: 'error',
          nodeId: node.id,
          nodeType: node.type,
          message: `节点 ${node.id} 仍挂载本地热更新草稿 ${node.type}，尚未冻结入库`,
          suggestion: '在右侧面板点击「冻结发布正式版」或运行 pnpm design:component publish',
        });
      }
      if (node.type === 'DesignGap') {
        issues.push({
          severity: 'error',
          nodeId: node.id,
          nodeType: node.type,
          message: `节点 ${node.id} 仍是未开发的组件缺口（DesignGap）`,
          suggestion: '使用 Agent 2 生成该组件并替换后再通过门禁',
        });
      }
    }

    const blockingCount = issues.filter((i) => i.severity === 'error').length;
    const warningCount = issues.filter((i) => i.severity === 'warning').length;
    return {
      ok: blockingCount === 0,
      blockingCount,
      warningCount,
      issues,
    };
  }
}
