import { Redis } from 'ioredis';
import { afterAll, describe, expect, it } from 'vitest';
import { computeGrayBucket, shouldHitGrayRelease } from '../common/gray-hash.js';
import { CLAIM_COUPON_LUA } from '../coupons/coupon-lua.js';

describe('@flash/core-server Gray Hash & Redis Lua Atomic Seckill', () => {
  const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6380');

  afterAll(async () => {
    await redis.quit();
  });

  it('guarantees deterministic UID gray bucketing and ~30% traffic distribution', () => {
    const first = computeGrayBucket('ny-2026', 'user_fixed_10086');
    for (let i = 0; i < 20; i++) {
      expect(computeGrayBucket('ny-2026', 'user_fixed_10086')).toBe(first);
    }

    let grayHits = 0;
    const total = 1000;
    for (let i = 0; i < total; i++) {
      if (shouldHitGrayRelease('ny-2026', `uid_${i}`, 'rel_v2', 30)) {
        grayHits += 1;
      }
    }
    // Statistical sanity: 30% of 1000 should fall cleanly within [240, 360]
    expect(grayHits).toBeGreaterThan(240);
    expect(grayHits).toBeLessThan(360);
  });

  it('prevents overselling, duplicate user claims, and double-deduction under 80 concurrent Lua calls', async () => {
    const stockKey = 'flash:test:coupon:stock';
    const usersKey = 'flash:test:coupon:users';
    await redis.del(stockKey, usersKey);
    await redis.set(stockKey, '10');

    // 60 distinct users + 20 duplicate bursts from user_0
    const tasks = Array.from({ length: 80 }, (_, idx) => {
      const userId = idx < 20 ? 'spammer_user_0' : `normal_user_${idx}`;
      const idemKey = `flash:test:idem:${idx}_${Date.now()}`;
      return redis.eval(
        CLAIM_COUPON_LUA,
        3,
        stockKey,
        usersKey,
        idemKey,
        userId,
        '30',
      ) as Promise<[number, number]>;
    });

    const results = await Promise.all(tasks);
    const claimedCount = results.filter(([code]) => code === 1).length;
    const duplicateUserRejected = results.filter(([code]) => code === -1).length;
    const outOfStockCount = results.filter(([code]) => code === 0).length;

    // Exact 10 winners, spammer_user_0 only won at most 1 time!
    expect(claimedCount).toBe(10);
    expect(duplicateUserRejected).toBeGreaterThanOrEqual(19);
    expect(outOfStockCount).toBe(80 - claimedCount - duplicateUserRejected);

    const finalStock = Number(await redis.get(stockKey));
    expect(finalStock).toBe(0);

    // Verify Idempotency-Key replay returns code = 2 without touching stock
    const replayIdem = 'flash:test:idem:replay_fixed';
    await redis.set(stockKey, '5');
    const firstCall = (await redis.eval(
      CLAIM_COUPON_LUA,
      3,
      stockKey,
      usersKey,
      replayIdem,
      'vip_retry_user',
      '30',
    )) as [number, number];
    const retryCall = (await redis.eval(
      CLAIM_COUPON_LUA,
      3,
      stockKey,
      usersKey,
      replayIdem,
      'vip_retry_user',
      '30',
    )) as [number, number];

    expect(firstCall).toEqual([1, 4]);
    expect(retryCall).toEqual([2, 4]);

    await redis.del(stockKey, usersKey, replayIdem);
  });
});
