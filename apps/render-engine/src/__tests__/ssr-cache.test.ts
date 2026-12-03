import { describe, expect, it } from 'vitest';
import { LruCache } from '../cache/lru-cache.js';
import { Singleflight } from '../cache/singleflight.js';

describe('@flash/render-engine L1 LRU & L2 Singleflight', () => {
  it('evicts least-recently-used key in O(1) and expires stale TTL entries', () => {
    const lru = new LruCache<string>({ maxEntries: 2, defaultTtlMs: 3000 });

    lru.set('a', 'page_a', 3000, 1000);
    lru.set('b', 'page_b', 3000, 1000);

    // Touch 'a' so 'b' becomes oldest
    expect(lru.get('a', 1500)).toBe('page_a');

    // Insert 'c' -> 'b' must be evicted!
    lru.set('c', 'page_c', 3000, 1600);
    expect(lru.get('b', 1600)).toBeUndefined();
    expect(lru.get('a', 1600)).toBe('page_a');
    expect(lru.get('c', 1600)).toBe('page_c');

    // Advance clock past TTL (1000 + 3000 = 4000)
    expect(lru.get('a', 4001)).toBeUndefined();
  });

  it('coalesces 200 concurrent cache-miss calls into exactly 1 upstream query via Singleflight', async () => {
    const sf = new Singleflight();
    let dbQueries = 0;

    const slowOriginQuery = async () => {
      dbQueries += 1;
      await new Promise((r) => setTimeout(r, 35));
      return { releaseId: 'rel_v2', versionNum: 2 };
    };

    const results = await Promise.all(
      Array.from({ length: 200 }, () => sf.run('page:ny-2026', slowOriginQuery)),
    );

    expect(dbQueries).toBe(1);
    expect(results.filter((r) => !r.shared).length).toBe(1);
    expect(results.filter((r) => r.shared).length).toBe(199);
    expect(results[199]?.value.versionNum).toBe(2);
  });
});
