import { PageSchema, type PageData } from '@flash/schema-protocol';
import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { computeGrayBucket, shouldHitGrayRelease } from '../common/gray-hash.js';
import { writeStaticHtmlSnapshot } from '../common/static-snapshot.js';
import { CouponsService } from '../coupons/coupons.service.js';
import { PrismaService } from '../infra/prisma.service.js';
import { RedisService } from '../infra/redis.service.js';

@Injectable()
export class PagesService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(RedisService) private readonly redis: RedisService,
    @Inject(CouponsService) private readonly couponsService: CouponsService,
  ) {}

  async getPageBySlug(slug: string) {
    const page = await this.prisma.page.findUnique({
      where: { slug },
      include: {
        releases: {
          orderBy: { versionNum: 'desc' },
          select: {
            id: true,
            versionNum: true,
            staticHtmlPath: true,
            createdAt: true,
          },
        },
        coupons: {
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    if (!page) {
      throw new NotFoundException(`Campaign page "${slug}" not found`);
    }

    return page;
  }

  async saveDraft(slug: string, rawSchema: unknown) {
    const parsed = PageSchema.safeParse(rawSchema);
    if (!parsed.success) {
      throw new BadRequestException({
        message: '双向扁平树 Schema 校验不通过',
        issues: parsed.error.issues,
      });
    }

    const rootNode = parsed.data.nodes[parsed.data.rootId];
    const nextTitle =
      rootNode && rootNode.type === 'PageRoot' ? rootNode.props.title : slug;

    return this.prisma.page.update({
      where: { slug },
      data: {
        title: nextTitle,
        draftSchema: parsed.data as unknown as object,
      },
    });
  }

  /**
   * 冻结发布不可变版本快照（核心壁垒模块 4 + 模块 2.3 L3 静态容灾生成）：
   * 1. 在事务内生成递增 `version_num`（联合唯一索引 `@@unique([pageId, versionNum])` 防并发冲突）；
   * 2. 预渲染纯静态 HTML 落盘供 SSR 故障兜底；
   * 3. 切换 `activeReleaseId`（或 `grayReleaseId`），并通过 Redis Pub/Sub 毫秒级广播清空全集群缓存！
   */
  async publishRelease(
    slug: string,
    options: { asGray?: boolean; grayRatio?: number },
  ) {
    const page = await this.prisma.page.findUnique({ where: { slug } });
    if (!page) throw new NotFoundException(`Page "${slug}" not found`);

    const validated = PageSchema.parse(page.draftSchema);

    const createdRelease = await this.prisma.$transaction(async (tx) => {
      const latest = await tx.pageRelease.findFirst({
        where: { pageId: page.id },
        orderBy: { versionNum: 'desc' },
        select: { versionNum: true },
      });
      const nextVersion = (latest?.versionNum ?? 0) + 1;

      const staticHtmlPath = writeStaticHtmlSnapshot({
        slug,
        versionNum: nextVersion,
        schema: validated,
        isActivePrimary: !options.asGray,
      });

      const release = await tx.pageRelease.create({
        data: {
          pageId: page.id,
          versionNum: nextVersion,
          schemaSnapshot: validated as unknown as object,
          staticHtmlPath,
        },
      });

      if (options.asGray) {
        await tx.page.update({
          where: { id: page.id },
          data: {
            grayReleaseId: release.id,
            grayRatio: Math.max(1, Math.min(100, options.grayRatio ?? 30)),
          },
        });
      } else {
        await tx.page.update({
          where: { id: page.id },
          data: {
            activeReleaseId: release.id,
          },
        });
      }

      return release;
    });

    await this.redis.purgePageCacheAndBroadcast(
      slug,
      options.asGray ? 'publish_gray' : 'publish_active',
    );

    return createdRelease;
  }

  async updateGrayStrategy(
    slug: string,
    params: { grayReleaseId: string | null; grayRatio: number },
  ) {
    const clampedRatio = Math.max(0, Math.min(100, Math.round(params.grayRatio)));
    const updated = await this.prisma.page.update({
      where: { slug },
      data: {
        grayReleaseId: clampedRatio === 0 ? null : params.grayReleaseId,
        grayRatio: params.grayReleaseId ? clampedRatio : 0,
      },
    });

    await this.redis.purgePageCacheAndBroadcast(slug, 'update_gray');
    return updated;
  }

  /**
   * 0.1ms 秒级紧急回滚：
   * 无需重新构建代码或覆盖快照，仅需将 `activeReleaseId` 切回目标历史版本并关闭灰度，同时广播失效 L1/L2 缓存！
   */
  async rollbackToRelease(slug: string, targetReleaseId: string) {
    const page = await this.prisma.page.findUnique({ where: { slug } });
    if (!page) throw new NotFoundException(`Page "${slug}" not found`);

    const targetRelease = await this.prisma.pageRelease.findFirst({
      where: { id: targetReleaseId, pageId: page.id },
    });
    if (!targetRelease) {
      throw new NotFoundException(`Release "${targetReleaseId}" not found for page "${slug}"`);
    }

    // 同步刷新最新主容灾快照文件
    writeStaticHtmlSnapshot({
      slug,
      versionNum: targetRelease.versionNum,
      schema: targetRelease.schemaSnapshot as unknown as PageData,
      isActivePrimary: true,
    });

    const updated = await this.prisma.page.update({
      where: { id: page.id },
      data: {
        activeReleaseId: targetRelease.id,
        grayReleaseId: null,
        grayRatio: 0,
      },
    });

    await this.redis.purgePageCacheAndBroadcast(slug, 'emergency_rollback');
    return updated;
  }

  /**
   * 供 C 端 SSR 引擎回源查询页面路由指针与快照内容
   */
  async getPagePointerMeta(slug: string) {
    const page = await this.prisma.page.findUnique({
      where: { slug },
      select: {
        id: true,
        slug: true,
        title: true,
        activeReleaseId: true,
        grayReleaseId: true,
        grayRatio: true,
      },
    });
    if (!page || !page.activeReleaseId) {
      throw new NotFoundException(`Published page "${slug}" not found`);
    }
    return page;
  }

  async getReleaseSnapshotById(releaseId: string) {
    const release = await this.prisma.pageRelease.findUnique({
      where: { id: releaseId },
      include: {
        page: {
          select: {
            id: true,
            slug: true,
            title: true,
          },
        },
      },
    });
    if (!release) {
      throw new NotFoundException(`Release "${releaseId}" not found`);
    }
    return release;
  }

  async resolveRenderTarget(slug: string, uid: string) {
    const pointer = await this.getPagePointerMeta(slug);
    const isGray = shouldHitGrayRelease(
      slug,
      uid,
      pointer.grayReleaseId,
      pointer.grayRatio,
    );
    const targetReleaseId =
      isGray && pointer.grayReleaseId ? pointer.grayReleaseId : pointer.activeReleaseId!;
    const release = await this.getReleaseSnapshotById(targetReleaseId);
    const couponMap = await this.couponsService.getLiveCouponStates(pointer.id, uid);

    return {
      pageId: pointer.id,
      slug: pointer.slug,
      releaseId: release.id,
      versionNum: release.versionNum,
      isGray,
      bucket: computeGrayBucket(slug, uid),
      grayRatio: pointer.grayRatio,
      schema: release.schemaSnapshot as unknown as PageData,
      couponMap,
    };
  }
}
