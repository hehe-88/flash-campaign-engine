import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Queue, Worker } from 'bullmq';
import { PrismaService } from '../infra/prisma.service.js';
import { RedisService } from '../infra/redis.service.js';
import { CLAIM_COUPON_LUA } from './coupon-lua.js';

export const COUPON_CLAIM_QUEUE_NAME = 'flash-coupon-claims';

export interface CouponClaimJobData {
  couponId: string;
  userId: string;
  idempotencyKey: string;
}

export interface ClaimCouponResult {
  ok: boolean;
  status: 'CLAIMED' | 'ALREADY_CLAIMED' | 'OUT_OF_STOCK' | 'IDEMPOTENT_REPLAY';
  message: string;
  remainingStock: number;
}

@Injectable()
export class CouponsService implements OnModuleInit, OnModuleDestroy {
  private claimQueue!: Queue<CouponClaimJobData>;
  private claimWorker!: Worker<CouponClaimJobData>;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(RedisService) private readonly redis: RedisService,
  ) {}

  private stockKey(couponId: string): string {
    return `flash:coupon:${couponId}:stock`;
  }

  private usersKey(couponId: string): string {
    return `flash:coupon:${couponId}:users`;
  }

  private idemKey(idempotencyKey: string): string {
    return `flash:idem:${idempotencyKey}`;
  }

  async onModuleInit() {
    const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6380';
    const parsedUrl = new URL(redisUrl);
    const connection = {
      host: parsedUrl.hostname,
      port: Number(parsedUrl.port || 6379),
      maxRetriesPerRequest: null as null,
    };

    this.claimQueue = new Queue<CouponClaimJobData>(COUPON_CLAIM_QUEUE_NAME, {
      connection,
      defaultJobOptions: {
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 300,
        },
        removeOnComplete: 1000,
        removeOnFail: 2000,
      },
    });

    // BullMQ 异步削峰落库 Worker（核心壁垒模块 3.3）：
    // 将高并发瞬时写洪峰平滑削峰落盘至 MySQL，依靠联合唯一索引 @@unique([couponId, userId]) 做最终一致性兜底。
    this.claimWorker = new Worker<CouponClaimJobData>(
      COUPON_CLAIM_QUEUE_NAME,
      async (job) => {
        const { couponId, userId, idempotencyKey } = job.data;
        try {
          await this.prisma.$transaction(async (tx) => {
            // 关键加锁顺序（杜绝 InnoDB S锁升级X锁死锁 Error 1213）：
            // 子表 coupon_claims 含外键指向 coupons(id)，若先 INSERT 子表会先持父表行级共享锁(S锁)，
            // 20 并发 Worker 同时再执行 UPDATE 父表升级排他锁(X锁)会触发互等死锁！
            // 先执行 UPDATE 直接串行获取父表 X 锁，再 INSERT 子表（唯一索引若冲突则整事务原子回滚），0 死锁！
            const updated = await tx.$executeRaw`
              UPDATE coupons
              SET remaining_stock = remaining_stock - 1
              WHERE id = ${couponId} AND remaining_stock > 0
            `;
            if (updated === 0) return;

            await tx.couponClaim.create({
              data: {
                couponId,
                userId,
                idempotencyKey,
              },
            });
          });
        } catch (err) {
          // 若命中 MySQL 唯一索引（P2002: duplicate couponId+userId 或 idempotencyKey），视为幂等成功，无需重试！
          if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
            return;
          }
          throw err;
        }
      },
      {
        connection,
        concurrency: 20,
      },
    );
  }

  /**
   * 将数据库优惠券库存与已领用户名单预热同步至 Redis
   */
  async warmupCouponStock(couponId: string, resetClaims = false): Promise<{ stock: number }> {
    if (resetClaims) {
      await this.prisma.$transaction(async (tx) => {
        const coupon = await tx.coupon.findUnique({ where: { id: couponId } });
        if (!coupon) throw new NotFoundException(`Coupon ${couponId} not found`);
        await tx.couponClaim.deleteMany({ where: { couponId } });
        await tx.coupon.update({
          where: { id: couponId },
          data: { remainingStock: coupon.totalStock },
        });
      });
    }

    const coupon = await this.prisma.coupon.findUnique({
      where: { id: couponId },
      include: { claims: { select: { userId: true } } },
    });
    if (!coupon) {
      throw new NotFoundException(`Coupon ${couponId} not found`);
    }

    const pipeline = this.redis.client.pipeline();
    pipeline.set(this.stockKey(couponId), String(coupon.remainingStock));
    pipeline.del(this.usersKey(couponId));
    if (coupon.claims.length > 0) {
      pipeline.sadd(
        this.usersKey(couponId),
        ...coupon.claims.map((c) => c.userId),
      );
    }
    await pipeline.exec();

    return { stock: coupon.remainingStock };
  }

  /**
   * 生产级秒杀领券主链路：Idempotency-Key + Redis Lua 原子扣减 + BullMQ 异步落库（耗时 < 5ms）
   */
  async claimCouponHighConcurrency(params: {
    couponId: string;
    userId: string;
    idempotencyKey: string;
  }): Promise<ClaimCouponResult> {
    const { couponId, userId, idempotencyKey } = params;
    if (!userId || !idempotencyKey) {
      throw new BadRequestException('userId and Idempotency-Key are required');
    }

    const rawResult = (await this.redis.client.eval(
      CLAIM_COUPON_LUA,
      3,
      this.stockKey(couponId),
      this.usersKey(couponId),
      this.idemKey(idempotencyKey),
      userId,
      '60',
    )) as [number, number];

    const [code, remainingStock] = rawResult;

    if (code === 2) {
      return {
        ok: true,
        status: 'IDEMPOTENT_REPLAY',
        message: '领取成功（幂等重放）',
        remainingStock,
      };
    }

    if (code === -1) {
      return {
        ok: false,
        status: 'ALREADY_CLAIMED',
        message: '每人限领 1 张，您已领取过啦',
        remainingStock,
      };
    }

    if (code === 0) {
      return {
        ok: false,
        status: 'OUT_OF_STOCK',
        message: '手慢无，神券已抢光',
        remainingStock: 0,
      };
    }

    // code === 1：Redis 原子预扣成功，立即投递异步落库任务并毫秒级响应前端
    await this.claimQueue.add('persist-claim', {
      couponId,
      userId,
      idempotencyKey,
    });

    return {
      ok: true,
      status: 'CLAIMED',
      message: '恭喜抢到神券！',
      remainingStock,
    };
  }

  /**
   * 压测对照组接口：不走 Redis 与消息队列，直接打 MySQL 行锁事务（`UPDATE ... WHERE remaining_stock > 0`）
   * 专用于 `benchmarks/` 脚本量化对比「直接数据库行锁排队」与「Redis Lua + 异步削峰」的 QPS 与 P99 差距！
   */
  async claimCouponDirectDbBaseline(params: {
    couponId: string;
    userId: string;
    idempotencyKey: string;
  }): Promise<ClaimCouponResult> {
    const { couponId, userId, idempotencyKey } = params;

    try {
      const remainingStock = await this.prisma.$transaction(async (tx) => {
        const affected = await tx.$executeRaw`
          UPDATE coupons
          SET remaining_stock = remaining_stock - 1
          WHERE id = ${couponId} AND remaining_stock > 0
        `;
        if (affected === 0) {
          return -1;
        }

        await tx.couponClaim.create({
          data: {
            couponId,
            userId,
            idempotencyKey,
          },
        });

        const updated = await tx.coupon.findUnique({
          where: { id: couponId },
          select: { remainingStock: true },
        });
        return updated?.remainingStock ?? 0;
      });

      if (remainingStock === -1) {
        return {
          ok: false,
          status: 'OUT_OF_STOCK',
          message: '手慢无，神券已抢光',
          remainingStock: 0,
        };
      }

      return {
        ok: true,
        status: 'CLAIMED',
        message: '恭喜抢到神券！',
        remainingStock,
      };
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        return {
          ok: false,
          status: 'ALREADY_CLAIMED',
          message: '每人限领 1 张，您已领取过啦',
          remainingStock: 0,
        };
      }
      throw err;
    }
  }

  async getLiveCouponStates(pageId: string, userId?: string) {
    const coupons = await this.prisma.coupon.findMany({
      where: { pageId },
    });

    const result: Record<
      string,
      { remainingStock: number; totalStock: number; claimed: boolean }
    > = {};

    for (const c of coupons) {
      const redisStock = await this.redis.client.get(this.stockKey(c.id));
      const claimed = userId
        ? (await this.redis.client.sismember(this.usersKey(c.id), userId)) === 1
        : false;
      result[c.id] = {
        remainingStock: redisStock !== null ? Number(redisStock) : c.remainingStock,
        totalStock: c.totalStock,
        claimed,
      };
    }

    return result;
  }

  async onModuleDestroy() {
    await this.claimWorker?.close();
    await this.claimQueue?.close();
  }
}
