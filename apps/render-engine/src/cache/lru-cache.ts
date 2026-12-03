/**
 * 手写带短 TTL 的 O(1) 进程内 LRU 缓存（核心壁垒模块 2.1 · L1 Cache）
 *
 * 底层原理：利用 ES6 `Map` 严格维护键插入顺序的特性：
 * - 每次 `get` 命中未过期元素时，先 `delete` 再重新 `set`，将其 O(1) 移至队尾（最近刚使用）；
 * - 当容量超出 `maxEntries` 时，`map.keys().next().value` 即为队头最久未使用元素，O(1) 淘汰。
 */
interface CacheRecord<V> {
  value: V;
  expiresAt: number;
}

export class LruCache<V> {
  private readonly store = new Map<string, CacheRecord<V>>();
  private readonly maxEntries: number;
  private readonly defaultTtlMs: number;

  constructor(options: { maxEntries: number; defaultTtlMs: number }) {
    this.maxEntries = Math.max(1, options.maxEntries);
    this.defaultTtlMs = Math.max(1, options.defaultTtlMs);
  }

  public get(key: string, now = Date.now()): V | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;

    if (now >= entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }

    // 刷新访问顺序至 Map 尾部（MRU）
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  public set(key: string, value: V, ttlMs = this.defaultTtlMs, now = Date.now()): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }

    this.store.set(key, {
      value,
      expiresAt: now + ttlMs,
    });
  }

  public delete(key: string): boolean {
    return this.store.delete(key);
  }

  public invalidateByPrefix(prefix: string): number {
    let removed = 0;
    for (const key of Array.from(this.store.keys())) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  public get size(): number {
    return this.store.size;
  }
}
