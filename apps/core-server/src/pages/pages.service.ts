import {
  PageSchema,
  WirePageSchema,
  auditPageForRelease,
  type MaterialLockEntry,
  type PageReleaseSnapshot,
  type WirePageData,
} from '@flash/schema-protocol';
import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  LocalMaterialRegistryRepository,
  LocalPageRepository,
  MATERIAL_REGISTRY_PORT,
  PAGE_REPOSITORY_PORT,
  type IMaterialRegistryRepository,
  type IPageRepository,
  type StoredPageRecord,
} from '../ports/index.js';

export interface PageAuditIssue {
  severity: 'error' | 'warning';
  nodeId: string;
  nodeType: string;
  message: string;
  suggestion?: string;
}

@Injectable()
export class PagesService {
  private readonly pageRepo: IPageRepository;
  private readonly materialRepo: IMaterialRegistryRepository;

  constructor(
    @Optional() @Inject(PAGE_REPOSITORY_PORT) pageRepo?: IPageRepository,
    @Optional() @Inject(MATERIAL_REGISTRY_PORT) materialRepo?: IMaterialRegistryRepository,
  ) {
    this.pageRepo = pageRepo ?? new LocalPageRepository();
    this.materialRepo = materialRepo ?? new LocalMaterialRegistryRepository();
  }

  private parseIncomingPageSchema(raw: unknown): WirePageData {
    // 若包含尚未注册到当前进程内存的远程 design.* 节点，先使用 WirePageSchema 校验结构
    const strict = PageSchema.safeParse(raw);
    if (strict.success) return strict.data;

    const wire = WirePageSchema.safeParse(raw);
    if (!wire.success) {
      throw new BadRequestException({
        message: '页面 Schema 校验未通过',
        issues: strict.error.issues,
      });
    }
    const hasRemoteDesignNode = Object.values(wire.data.nodes).some((n) =>
      n.type.startsWith('design.'),
    );
    if (!hasRemoteDesignNode) {
      throw new BadRequestException({
        message: '页面 Schema 校验未通过',
        issues: strict.error.issues,
      });
    }
    return wire.data;
  }

  private normalizeSlug(raw: string): string {
    const cleaned = raw
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48);
    return cleaned || 'design';
  }

  private async generateUniqueSlug(title: string, requestedSlug?: string): Promise<string> {
    const base = this.normalizeSlug(requestedSlug || title);
    if (!(await this.pageRepo.getBySlug(base))) return base;
    for (let i = 0; i < 6; i++) {
      const candidate = `${base}-${Date.now().toString(36).slice(-4)}${i ? i : ''}`;
      if (!(await this.pageRepo.getBySlug(candidate))) return candidate;
    }
    return `${base}-${Math.random().toString(36).slice(2, 7)}`;
  }

  async listPages() {
    const pages = await this.pageRepo.listPages();
    return pages.map((p) => {
      const meta = (p.designMeta ?? null) as { analysis?: { components?: unknown[] } } | null;
      return {
        id: p.id,
        slug: p.slug,
        title: p.title,
        revision: p.revision,
        liveReleaseId: p.liveReleaseId,
        componentCount: meta?.analysis?.components?.length ?? 0,
        updatedAt: p.updatedAt,
      };
    });
  }

  async getPageBySlug(slug: string): Promise<StoredPageRecord> {
    const page = await this.pageRepo.getBySlug(slug);
    if (!page) {
      throw new NotFoundException(`未找到设计会话 "${slug}"`);
    }
    return page;
  }

  async createPage(
    body: { slug?: string; title?: string; schema?: unknown; designMeta?: unknown },
    actor = 'local-user',
  ) {
    const schema = this.parseIncomingPageSchema(body.schema);
    const rootTitle = (schema.nodes[schema.rootId]?.props as { title?: string } | undefined)?.title;
    const title = (body.title?.trim() || rootTitle || '未命名设计稿').slice(0, 128);
    const slug = await this.generateUniqueSlug(title, body.slug);
    return this.pageRepo.createPage({
      slug,
      title,
      draftSchema: schema,
      designMeta: body.designMeta ?? null,
      actor,
    });
  }

  async saveDraft(
    slug: string,
    body: { schema?: unknown; designMeta?: unknown; expectedRevision?: number },
    actor = 'local-user',
  ) {
    const existing = await this.getPageBySlug(slug);
    const schema = this.parseIncomingPageSchema(body.schema);
    const rootTitle = (schema.nodes[schema.rootId]?.props as { title?: string } | undefined)?.title;
    const updated = await this.pageRepo.updatePageDraft(
      slug,
      {
        title: (rootTitle || existing.title).slice(0, 128),
        draftSchema: schema,
        ...(body.designMeta !== undefined ? { designMeta: body.designMeta } : {}),
        ...(body.expectedRevision !== undefined
          ? { expectedRevision: body.expectedRevision }
          : {}),
      },
      actor,
    );
    if (!updated) throw new NotFoundException(`未找到设计会话 "${slug}"`);
    return updated;
  }

  async deletePage(slug: string) {
    if (!(await this.pageRepo.deletePage(slug))) {
      throw new NotFoundException(`未找到设计会话 "${slug}"`);
    }
    return { deleted: true, slug };
  }

  auditSchema(rawSchema: unknown) {
    const schema = this.parseIncomingPageSchema(rawSchema);
    const issues: PageAuditIssue[] = [];

    for (const node of Object.values(schema.nodes)) {
      if (
        node.type.startsWith('design.') &&
        (node.type.endsWith('@dev') || node.type.includes('@draft-'))
      ) {
        issues.push({
          severity: 'error',
          nodeId: node.id,
          nodeType: node.type,
          message: `节点 ${node.id} 仍挂载未发布的草稿组件 ${node.type}，禁止直接发布上线`,
          suggestion: '在右侧面板点击「冻结发布正式版」并替换为正式版本号后再发布',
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

  /**
   * 生成不可变页面发布快照（PageRelease）：
   * 1. 强门禁拦截任何残留 @draft / @dev / DesignGap
   * 2. 锁定页面引用的全部远程组件 bundleUrl 与 integrity 哈希
   */
  async publishPage(slug: string, actor = 'local-user'): Promise<PageReleaseSnapshot> {
    const page = await this.getPageBySlug(slug);
    const schema = this.parseIncomingPageSchema(page.draftSchema);
    const audit = auditPageForRelease(schema);
    if (!audit.canRelease) {
      throw new BadRequestException({
        message: '页面未通过发布门禁，请先处理草稿组件与未填补缺口',
        blockingReasons: audit.blockingReasons,
      });
    }

    const resolved = await this.materialRepo.getVersionsByTypes(audit.publishedDesignTypes);
    const materialsLock: Record<string, MaterialLockEntry> = {};
    for (const type of audit.publishedDesignTypes) {
      const meta = resolved[type];
      if (meta && meta.version) {
        materialsLock[type] = {
          bundleUrl: meta.bundleUrl,
          integrity: meta.bundleIntegrity,
          version: meta.version,
          manifest: meta.manifest,
        };
      }
    }

    return this.pageRepo.createReleaseSnapshot({
      slug,
      schemaSnapshot: schema,
      materialsLock,
      publishedBy: actor,
    });
  }

  async getLiveRelease(slug: string): Promise<PageReleaseSnapshot> {
    const release = await this.pageRepo.getLiveRelease(slug);
    if (!release) {
      throw new NotFoundException(`页面 "${slug}" 尚未发布正式版本`);
    }
    return release;
  }

  async listReleases(slug: string): Promise<PageReleaseSnapshot[]> {
    return this.pageRepo.listReleases(slug);
  }
}
