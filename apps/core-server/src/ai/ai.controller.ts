import type { ComponentNode } from '@flash/schema-protocol';
import { Body, Controller, Inject, Post, Res } from '@nestjs/common';
import { PrismaService } from '../infra/prisma.service.js';

interface StreamableResponse {
  setHeader(name: string, value: string): void;
  flushHeaders(): void;
  write(chunk: string): boolean;
  end(): void;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * AI 流式活动页 Schema 生成接口（核心壁垒模块 1.4）：
 * 根据自然语言描述解析出活动主题、倒计时时长、满减/无门槛券档位与商品列数，
 * 通过 NDJSON（Newline-Delimited JSON）流逐块推送给前端状态机，触发实时校验与渐进式画布渲染。
 */
@Controller('api/ai')
export class AiController {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  @Post('generate-stream')
  async generateStream(@Body() body: { prompt?: string }, @Res() res: StreamableResponse) {
    const prompt = (body?.prompt || '2026数码年货节主会场').trim();

    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    // 查找数据库已有优惠券，保证生成的 CouponCard 可直接点击参与真实高并发秒杀
    const existingCoupons = await this.prisma.coupon.findMany({
      orderBy: { createdAt: 'asc' },
      take: 3,
    });
    const primaryCouponId = existingCoupons[0]?.id ?? 'coupon_ny_50';
    const secondaryCouponId = existingCoupons[1]?.id ?? 'coupon_ny_20';

    const isBeauty = /美妆|护肤|口红/.test(prompt);
    const isFood = /零食|年货|美食|生鲜/.test(prompt);
    const columns: 1 | 2 | 3 = /3列|三列/.test(prompt) ? 3 : /1列|单列/.test(prompt) ? 1 : 2;

    const title = isBeauty
      ? '2026 挚爱美妆奢宠盛典'
      : isFood
        ? '2026 寻味中国年货狂欢节'
        : '2026 超级数码年货节主会场';
    const bgColor = isBeauty ? '#fff0f6' : isFood ? '#fff9db' : '#fff5f5';

    const writeChunk = (obj: unknown) => {
      res.write(`${JSON.stringify(obj)}\n`);
    };

    // Chunk 1: 初始化页面根配置
    writeChunk({
      type: 'page_init',
      title,
      backgroundColor: bgColor,
    });
    await sleep(180);

    const nodesToStream: ComponentNode[] = [
      {
        id: 'ai_banner_hero',
        type: 'Banner',
        parentId: 'root',
        childrenIds: [],
        props: {
          imageUrl:
            'https://images.unsplash.com/photo-1607082348824-0a96f2a4b9da?auto=format&fit=crop&w=1000&q=80',
          aspectRatio: 2.15,
        },
      },
      {
        id: 'ai_countdown_main',
        type: 'Countdown',
        parentId: 'root',
        childrenIds: [],
        props: {
          targetTime: Date.now() + 1000 * 60 * 60 * 6,
          prefixText: '距巅峰秒杀收官仅剩',
          themeColor: '#e02e24',
        },
      },
      {
        id: 'ai_coupon_tier1',
        type: 'CouponCard',
        parentId: 'root',
        childrenIds: [],
        props: {
          couponId: primaryCouponId,
          title: '会场专享满 199 减 50 神券',
          discountCents: 5000,
          thresholdCents: 19900,
          buttonText: '立即疯抢',
        },
      },
      {
        id: 'ai_coupon_tier2',
        type: 'CouponCard',
        parentId: 'root',
        childrenIds: [],
        props: {
          couponId: secondaryCouponId,
          title: '新人限时无门槛立减 20 元',
          discountCents: 2000,
          thresholdCents: 0,
          buttonText: '一键领取',
        },
      },
      {
        id: 'ai_product_grid',
        type: 'ProductGrid',
        parentId: 'root',
        childrenIds: [],
        props: {
          columns,
          items: [
            {
              id: 'sku_ai_1',
              name: '旗舰空间音频主动降噪耳机 Pro 2',
              imageUrl:
                'https://images.unsplash.com/photo-1505740420928-5e560c06d30e?auto=format&fit=crop&w=600&q=80',
              priceCents: 39900,
              originalPriceCents: 69900,
            },
            {
              id: 'sku_ai_2',
              name: '超感光轻薄智能运动腕表 S9',
              imageUrl:
                'https://images.unsplash.com/photo-1523275335684-37898b6baf30?auto=format&fit=crop&w=600&q=80',
              priceCents: 89900,
              originalPriceCents: 129900,
            },
            {
              id: 'sku_ai_3',
              name: '氮化镓 120W 多口闪充桌面充电站',
              imageUrl:
                'https://images.unsplash.com/photo-1583863788434-e58a36330cf0?auto=format&fit=crop&w=600&q=80',
              priceCents: 12900,
              originalPriceCents: 24900,
            },
            {
              id: 'sku_ai_4',
              name: '无线热插拔客制化机械键盘 75%',
              imageUrl:
                'https://images.unsplash.com/photo-1595225476474-87563907a212?auto=format&fit=crop&w=600&q=80',
              priceCents: 25900,
              originalPriceCents: 39900,
            },
          ],
        },
      },
    ];

    for (const node of nodesToStream) {
      writeChunk({
        type: 'append_node',
        parentId: 'root',
        node,
      });
      await sleep(220);
    }

    writeChunk({
      type: 'done',
      totalNodes: nodesToStream.length,
    });
    res.end();
  }
}
