/**
 * Singleflight 并发请求合并器（核心壁垒模块 2.2 · 防缓存击穿）：
 *
 * 痛点场景：活动整点开抢第 1 秒或热门页面缓存过期瞬间，1,000 个并发请求同时发生缓存未命中（Cache Miss）。
 * 若不合并，1,000 个请求会同时穿透打向后端与 MySQL 造成连接池被打满雪崩。
 *
 * 机制：以 `key` 为粒度维护正在执行中的 Promise 字典 `inFlight`：
 * 第 1 个请求发起真实异步回源，后续 999 个同 key 并发请求直接复用同一个 Promise 引用，源站压力瞬间降低 99.9%！
 */
export interface SingleflightResult<T> {
  value: T;
  /** true 表示复用了其它并发请求的回源结果，未重复发起下游 IO */
  shared: boolean;
}

export class Singleflight {
  private readonly inFlight = new Map<string, Promise<unknown>>();

  public async run<T>(key: string, fn: () => Promise<T>): Promise<SingleflightResult<T>> {
    const existing = this.inFlight.get(key) as Promise<T> | undefined;
    if (existing) {
      const value = await existing;
      return { value, shared: true };
    }

    const promise = (async () => {
      try {
        return await fn();
      } finally {
        this.inFlight.delete(key);
      }
    })();

    this.inFlight.set(key, promise);
    const value = await promise;
    return { value, shared: false };
  }

  public get activeCount(): number {
    return this.inFlight.size;
  }
}
