import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { Redis } from 'ioredis';

export const CACHE_INVALIDATE_CHANNEL = 'flash:cache:invalidate';

@Injectable()
export class RedisService implements OnModuleDestroy {
  public readonly client: Redis;

  constructor() {
    const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6380';
    this.client = new Redis(redisUrl, {
      maxRetriesPerRequest: null,
    });
  }

  /**
   * 版本发布、灰度调整或秒级回滚时：
   * 1. 先清理 Redis L2 页面指针与 Schema 缓存（防止渲染节点收到广播清空 L1 后又从旧 L2 读回脏数据！）；
   * 2. 再通过 Redis Pub/Sub 向所有 C 端 SSR 渲染实例广播毫秒级失效消息，清空各节点内存 L1 LRU。
   */
  async purgePageCacheAndBroadcast(slug: string, reason: string): Promise<void> {
    await this.client.del(`flash:l2:page-pointer:${slug}`);
    const payload = JSON.stringify({
      slug,
      reason,
      timestamp: Date.now(),
    });
    await this.client.publish(CACHE_INVALIDATE_CHANNEL, payload);
  }

  async onModuleDestroy() {
    await this.client.quit();
  }
}
