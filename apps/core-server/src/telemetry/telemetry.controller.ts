import { Body, Controller, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { PrismaService } from '../infra/prisma.service.js';

interface RawIncomingEvent {
  pageId: string;
  releaseId: string;
  eventType: string;
  userId?: string;
  metricsJson?: Record<string, unknown>;
}

@Controller('api/telemetry')
export class TelemetryController {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /**
   * 接收端侧 `@flash/tracker-sdk` 通过 `navigator.sendBeacon` 批量投递的埋点事件
   */
  @Post('collect')
  @HttpCode(204)
  async collect(@Body() body: { events?: RawIncomingEvent[] } | string) {
    let parsedBody: { events?: RawIncomingEvent[] } = {};
    if (typeof body === 'string') {
      try {
        parsedBody = JSON.parse(body) as { events?: RawIncomingEvent[] };
      } catch {
        return;
      }
    } else if (body && typeof body === 'object') {
      parsedBody = body;
    }

    const events = parsedBody.events;
    if (!Array.isArray(events) || events.length === 0) return;

    const validRows = events
      .filter((e) => e.pageId && e.releaseId && e.eventType)
      .map((e) => ({
        pageId: String(e.pageId).slice(0, 36),
        releaseId: String(e.releaseId).slice(0, 36),
        eventType: String(e.eventType).slice(0, 32),
        userId: e.userId ? String(e.userId).slice(0, 64) : null,
        metricsJson: e.metricsJson ? (e.metricsJson as object) : undefined,
      }));

    if (validRows.length > 0) {
      await this.prisma.telemetryEvent.createMany({
        data: validRows,
      });
    }
  }

  /**
   * 灰度版本 A/B 转化漏斗与 Web Vitals 性能指标聚合查询：
   * 直接命中 `telemetry_events(page_id, release_id, event_type, created_at)` 最左前缀复合索引！
   */
  @Get('funnel/:pageId')
  async getFunnel(@Param('pageId') pageId: string) {
    const page = await this.prisma.page.findUnique({
      where: { id: pageId },
      include: {
        releases: {
          orderBy: { versionNum: 'desc' },
          take: 5,
        },
      },
    });

    if (!page) {
      return { buckets: [] };
    }

    const buckets = [];
    for (const rel of page.releases) {
      const grouped = await this.prisma.telemetryEvent.groupBy({
        by: ['eventType'],
        where: {
          pageId,
          releaseId: rel.id,
        },
        _count: {
          _all: true,
        },
      });

      const counts: Record<string, number> = {};
      for (const g of grouped) {
        counts[g.eventType] = g._count._all;
      }

      const vitalsRows = await this.prisma.telemetryEvent.findMany({
        where: {
          pageId,
          releaseId: rel.id,
          eventType: 'vitals',
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
        select: { metricsJson: true },
      });

      let sumTtfb = 0;
      let cntTtfb = 0;
      let sumFcp = 0;
      let cntFcp = 0;
      let sumLcp = 0;
      let cntLcp = 0;
      let sumCls = 0;
      let cntCls = 0;

      for (const row of vitalsRows) {
        const m = (row.metricsJson ?? {}) as Record<string, unknown>;
        if (typeof m.ttfb === 'number') {
          sumTtfb += m.ttfb;
          cntTtfb += 1;
        }
        if (typeof m.fcp === 'number') {
          sumFcp += m.fcp;
          cntFcp += 1;
        }
        if (typeof m.lcp === 'number') {
          sumLcp += m.lcp;
          cntLcp += 1;
        }
        if (typeof m.cls === 'number') {
          sumCls += m.cls;
          cntCls += 1;
        }
      }

      let roleBadge = '历史快照';
      if (rel.id === page.activeReleaseId) roleBadge = '🟢 正式版';
      else if (rel.id === page.grayReleaseId && page.grayRatio > 0)
        roleBadge = `🟣 灰度实验版 (${page.grayRatio}%)`;

      buckets.push({
        releaseId: rel.id,
        label: `v${rel.versionNum} · ${roleBadge}`,
        pv: counts.pv ?? 0,
        expose: counts.expose ?? 0,
        click: counts.click ?? 0,
        claim: counts.claim ?? 0,
        avgTtfb: cntTtfb > 0 ? Math.round(sumTtfb / cntTtfb) : null,
        avgFcp: cntFcp > 0 ? Math.round(sumFcp / cntFcp) : null,
        avgLcp: cntLcp > 0 ? Math.round(sumLcp / cntLcp) : null,
        avgCls: cntCls > 0 ? Number((sumCls / cntCls).toFixed(3)) : null,
      });
    }

    return { buckets };
  }
}
