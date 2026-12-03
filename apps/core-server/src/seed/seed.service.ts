import type { PageData } from '@flash/schema-protocol';
import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { writeStaticHtmlSnapshot } from '../common/static-snapshot.js';
import { CouponsService } from '../coupons/coupons.service.js';
import { PrismaService } from '../infra/prisma.service.js';

@Injectable()
export class SeedService implements OnApplicationBootstrap {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CouponsService) private readonly couponsService: CouponsService,
  ) {}

  async onApplicationBootstrap() {
    const slug = 'ny-2026';
    const existing = await this.prisma.page.findUnique({ where: { slug } });
    if (existing?.activeReleaseId) {
      // 确保重启后 Redis 库存始终预热就绪
      const coupons = await this.prisma.coupon.findMany({ where: { pageId: existing.id } });
      for (const c of coupons) {
        await this.couponsService.warmupCouponStock(c.id, false);
      }
      return;
    }
    if (existing && !existing.activeReleaseId) {
      await this.prisma.page.delete({ where: { id: existing.id } });
    }

    const coupon50Id = 'coupon_ny_50';
    const coupon20Id = 'coupon_ny_20';
    const targetEndMs = Date.now() + 1000 * 60 * 60 * 12;

    const v1Schema: PageData = {
      version: 1,
      rootId: 'root',
      nodes: {
        root: {
          id: 'root',
          type: 'PageRoot',
          parentId: null,
          childrenIds: ['hero_1', 'cd_1', 'cp_50', 'grid_1'],
          props: { title: '2026 数码年货节超级秒杀会场', backgroundColor: '#fff5f5' },
        },
        hero_1: {
          id: 'hero_1',
          type: 'Banner',
          parentId: 'root',
          childrenIds: [],
          props: {
            imageUrl:
              'https://images.unsplash.com/photo-1607082348824-0a96f2a4b9da?auto=format&fit=crop&w=1000&q=80',
            aspectRatio: 2.1,
          },
        },
        cd_1: {
          id: 'cd_1',
          type: 'Countdown',
          parentId: 'root',
          childrenIds: [],
          props: {
            targetTime: targetEndMs,
            prefixText: '距百亿补贴整点开抢还剩',
            themeColor: '#e02e24',
          },
        },
        cp_50: {
          id: 'cp_50',
          type: 'CouponCard',
          parentId: 'root',
          childrenIds: [],
          props: {
            couponId: coupon50Id,
            title: '满 199 减 50 数码神券',
            discountCents: 5000,
            thresholdCents: 19900,
            buttonText: '立即疯抢',
          },
        },
        grid_1: {
          id: 'grid_1',
          type: 'ProductGrid',
          parentId: 'root',
          childrenIds: [],
          props: {
            columns: 2,
            items: [
              {
                id: 'sku_101',
                name: '旗舰无线降噪耳机 Pro',
                imageUrl:
                  'https://images.unsplash.com/photo-1505740420928-5e560c06d30e?auto=format&fit=crop&w=600&q=80',
                priceCents: 29900,
                originalPriceCents: 59900,
              },
              {
                id: 'sku_102',
                name: '智能运动心率手表 Ultra',
                imageUrl:
                  'https://images.unsplash.com/photo-1523275335684-37898b6baf30?auto=format&fit=crop&w=600&q=80',
                priceCents: 79900,
                originalPriceCents: 119900,
              },
            ],
          },
        },
      },
    };

    // v2 灰度实验版：把「无门槛立减 20 元神券」置顶放在头图下方测试领券转化率提升！
    const v2GraySchema: PageData = {
      ...v1Schema,
      nodes: {
        ...v1Schema.nodes,
        root: {
          ...v1Schema.nodes.root!,
          childrenIds: ['hero_1', 'cd_1', 'cp_20_gray', 'cp_50', 'grid_1'],
        },
        cp_20_gray: {
          id: 'cp_20_gray',
          type: 'CouponCard',
          parentId: 'root',
          childrenIds: [],
          props: {
            couponId: coupon20Id,
            title: '【灰度实验专享】无门槛立减 20 元红包',
            discountCents: 2000,
            thresholdCents: 0,
            buttonText: '0门槛秒领',
          },
        },
      },
    };

    const page = await this.prisma.page.create({
      data: {
        slug,
        title: '2026 数码年货节超级秒杀会场',
        draftSchema: v2GraySchema as unknown as object,
        grayRatio: 30,
      },
    });

    await this.prisma.coupon.createMany({
      data: [
        {
          id: coupon50Id,
          pageId: page.id,
          title: '满 199 减 50 数码神券',
          discountCents: 5000,
          thresholdCents: 19900,
          totalStock: 100,
          remainingStock: 100,
          perUserLimit: 1,
          startAt: new Date(Date.now() - 3600_000),
          endAt: new Date(targetEndMs),
        },
        {
          id: coupon20Id,
          pageId: page.id,
          title: '无门槛立减 20 元红包',
          discountCents: 2000,
          thresholdCents: 0,
          totalStock: 50,
          remainingStock: 50,
          perUserLimit: 1,
          startAt: new Date(Date.now() - 3600_000),
          endAt: new Date(targetEndMs),
        },
      ],
    });

    const v1Path = writeStaticHtmlSnapshot({
      slug,
      versionNum: 1,
      schema: v1Schema,
      isActivePrimary: true,
    });

    const v2Path = writeStaticHtmlSnapshot({
      slug,
      versionNum: 2,
      schema: v2GraySchema,
      isActivePrimary: false,
    });

    const relV1 = await this.prisma.pageRelease.create({
      data: {
        pageId: page.id,
        versionNum: 1,
        schemaSnapshot: v1Schema as unknown as object,
        staticHtmlPath: v1Path,
      },
    });

    const relV2 = await this.prisma.pageRelease.create({
      data: {
        pageId: page.id,
        versionNum: 2,
        schemaSnapshot: v2GraySchema as unknown as object,
        staticHtmlPath: v2Path,
      },
    });

    await this.prisma.page.update({
      where: { id: page.id },
      data: {
        activeReleaseId: relV1.id,
        grayReleaseId: relV2.id,
        grayRatio: 30,
      },
    });

    await this.couponsService.warmupCouponStock(coupon50Id, false);
    await this.couponsService.warmupCouponStock(coupon20Id, false);

    // 预置部分真实基线漏斗与性能埋点数据，便于首次打开看板直观对比 v1 正式版 vs v2 灰度版
    const seedTelemetry = [
      ...Array.from({ length: 120 }, () => ({
        pageId: page.id,
        releaseId: relV1.id,
        eventType: 'pv',
      })),
      ...Array.from({ length: 92 }, () => ({
        pageId: page.id,
        releaseId: relV1.id,
        eventType: 'expose',
      })),
      ...Array.from({ length: 34 }, () => ({
        pageId: page.id,
        releaseId: relV1.id,
        eventType: 'click',
      })),
      ...Array.from({ length: 19 }, () => ({
        pageId: page.id,
        releaseId: relV1.id,
        eventType: 'claim',
      })),
      {
        pageId: page.id,
        releaseId: relV1.id,
        eventType: 'vitals',
        metricsJson: { ttfb: 18, fcp: 165, lcp: 310, cls: 0.002 },
      },
      ...Array.from({ length: 50 }, () => ({
        pageId: page.id,
        releaseId: relV2.id,
        eventType: 'pv',
      })),
      ...Array.from({ length: 44 }, () => ({
        pageId: page.id,
        releaseId: relV2.id,
        eventType: 'expose',
      })),
      ...Array.from({ length: 26 }, () => ({
        pageId: page.id,
        releaseId: relV2.id,
        eventType: 'click',
      })),
      ...Array.from({ length: 18 }, () => ({
        pageId: page.id,
        releaseId: relV2.id,
        eventType: 'claim',
      })),
      {
        pageId: page.id,
        releaseId: relV2.id,
        eventType: 'vitals',
        metricsJson: { ttfb: 15, fcp: 152, lcp: 288, cls: 0.001 },
      },
    ];

    await this.prisma.telemetryEvent.createMany({ data: seedTelemetry });
  }
}
