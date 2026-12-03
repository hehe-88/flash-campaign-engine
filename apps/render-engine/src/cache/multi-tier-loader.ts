import type { PageData } from '@flash/schema-protocol';
import { Redis } from 'ioredis';
import { LruCache } from './lru-cache.js';
import { Singleflight } from './singleflight.js';

export const CACHE_INVALIDATE_CHANNEL = 'flash:cache:invalidate';

export interface PagePointerMeta {
  id: string;
  slug: string;
  title: string;
  activeReleaseId: string;
  grayReleaseId: string | null;
  grayRatio: number;
}

export interface ReleaseSnapshotData {
  id: string;
  pageId: string;
  versionNum: number;
  schemaSnapshot: PageData;
}

export type CacheTierTag = 'L1-HIT' | 'L2-HIT' | 'L2-COALESCED' | 'ORIGIN-MISS';

export class MultiTierPageLoader {
  public readonly l1PointerCache = new LruCache<PagePointerMeta>({
    maxEntries: 200,
    // L1 短缓存 3 秒：扛住整点开抢瞬时数万 QPS 洪峰，同时配合 Pub/Sub 实现回滚毫秒级清空
    defaultTtlMs: 3000,
  });

  public readonly l1ReleaseCache = new LruCache<ReleaseSnapshotData>({
    maxEntries: 200,
    // 历史快照不可变（Immutable），本地缓存可安全保留 60 秒
    defaultTtlMs: 60_000,
  });

  private readonly singleflight = new Singleflight();
  private readonly redis: Redis;
  private readonly subRedis: Redis;
  private readonly coreApiBase: string;
  public originPointerFetches = 0;

  constructor(options: { redisUrl: string; coreApiBase: string }) {
    this.coreApiBase = options.coreApiBase;
    this.redis = new Redis(options.redisUrl, { lazyConnect: false, maxRetriesPerRequest: 1 });
    this.subRedis = new Redis(options.redisUrl, { lazyConnect: false, maxRetriesPerRequest: 1 });

    // 订阅控制面发布/回滚广播，毫秒级清空本地进程内 L1 缓存
    void this.subRedis.subscribe(CACHE_INVALIDATE_CHANNEL).catch(() => {});
    this.subRedis.on('message', (channel, message) => {
      if (channel !== CACHE_INVALIDATE_CHANNEL) return;
      try {
        const parsed = JSON.parse(message) as { slug?: string };
        if (parsed.slug) {
          this.l1PointerCache.delete(`pointer:${parsed.slug}`);
        }
      } catch {
        // ignore malformed broadcast
      }
    });
  }

  public async getPagePointer(
    slug: string,
  ): Promise<{ data: PagePointerMeta; tier: CacheTierTag }> {
    const l1Key = `pointer:${slug}`;
    const l1Hit = this.l1PointerCache.get(l1Key);
    if (l1Hit) {
      return { data: l1Hit, tier: 'L1-HIT' };
    }

    const l2Key = `flash:l2:page-pointer:${slug}`;
    let tierFromOrigin: CacheTierTag = 'ORIGIN-MISS';

    const { value, shared } = await this.singleflight.run(l2Key, async () => {
      // 1. 先查 L2 Redis 缓存
      const cachedJson = await this.redis.get(l2Key);
      if (cachedJson) {
        tierFromOrigin = 'L2-HIT';
        return JSON.parse(cachedJson) as PagePointerMeta;
      }

      // 2. L2 未命中：使用 Redis 分布式短互斥锁 + 回源控制面查询 MySQL
      this.originPointerFetches += 1;
      const res = await fetch(`${this.coreApiBase}/render/pointer/${encodeURIComponent(slug)}`);
      if (!res.ok) {
        throw new Error(`Upstream pointer fetch failed with HTTP ${res.status}`);
      }
      const pointer = (await res.json()) as PagePointerMeta;

      await this.redis.set(l2Key, JSON.stringify(pointer), 'EX', 30);
      return pointer;
    });

    this.l1PointerCache.set(l1Key, value);
    return {
      data: value,
      tier: shared ? 'L2-COALESCED' : tierFromOrigin,
    };
  }

  public async getReleaseSnapshot(releaseId: string): Promise<ReleaseSnapshotData> {
    const l1Key = `release:${releaseId}`;
    const l1Hit = this.l1ReleaseCache.get(l1Key);
    if (l1Hit) return l1Hit;

    const l2Key = `flash:l2:release:${releaseId}`;
    const { value } = await this.singleflight.run(l2Key, async () => {
      const cachedJson = await this.redis.get(l2Key);
      if (cachedJson) {
        return JSON.parse(cachedJson) as ReleaseSnapshotData;
      }

      const res = await fetch(
        `${this.coreApiBase}/render/release/${encodeURIComponent(releaseId)}`,
      );
      if (!res.ok) {
        throw new Error(`Upstream release fetch failed with HTTP ${res.status}`);
      }
      const release = (await res.json()) as ReleaseSnapshotData;

      // 快照不可变，L2 缓存 1 小时
      await this.redis.set(l2Key, JSON.stringify(release), 'EX', 3600);
      return release;
    });

    this.l1ReleaseCache.set(l1Key, value);
    return value;
  }

  public async getLiveCoupons(pageId: string, uid: string) {
    try {
      const res = await fetch(
        `${this.coreApiBase}/render/coupons/${encodeURIComponent(pageId)}?uid=${encodeURIComponent(uid)}`,
      );
      if (!res.ok) return {};
      return (await res.json()) as Record<
        string,
        { remainingStock: number; totalStock: number; claimed: boolean }
      >;
    } catch {
      return {};
    }
  }

  public async close(): Promise<void> {
    await this.subRedis.quit();
    await this.redis.quit();
  }
}
