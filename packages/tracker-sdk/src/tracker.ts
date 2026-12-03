/**
 * 零依赖端侧性能与真实有效曝光采集 SDK（核心壁垒模块 5）
 *
 * 三大核心机制：
 * 1. Web Vitals 采集：通过 PerformanceObserver 监听 TTFB / FCP / LCP / CLS；
 * 2. 真实有效曝光：共享单个 IntersectionObserver 实例，仅当组件可见面积 >= 50% 且连续停留 >= 500ms 才判定为有效曝光（快速滑过自动取消定时器，单次会话去重）；
 * 3. 无损队列上报：内存缓冲满 10 条或每 5 秒批量发送；页面隐藏/关闭（visibilitychange === 'hidden'）时通过 navigator.sendBeacon 兜底无损投递。
 */

export type TelemetryEventType = 'pv' | 'expose' | 'click' | 'claim' | 'vitals';

export interface TelemetryEventPayload {
  pageId: string;
  releaseId: string;
  eventType: TelemetryEventType;
  userId?: string;
  metricsJson?: Record<string, unknown>;
  timestamp: number;
}

export interface TrackerOptions {
  endpoint: string;
  pageId: string;
  releaseId: string;
  userId?: string;
  batchSize?: number;
  flushIntervalMs?: number;
  exposureRatioThreshold?: number;
  exposureDwellMs?: number;
  /** 可选自定义发送器（便于 Node 环境单测注入断言） */
  transport?: (endpoint: string, jsonBody: string) => void;
}

export class FlashTracker {
  private readonly endpoint: string;
  private readonly pageId: string;
  private readonly releaseId: string;
  private readonly userId?: string;
  private readonly batchSize: number;
  private readonly flushIntervalMs: number;
  private readonly exposureRatioThreshold: number;
  private readonly exposureDwellMs: number;
  private readonly customTransport?: (endpoint: string, jsonBody: string) => void;

  private queue: TelemetryEventPayload[] = [];
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private intersectionObserver: IntersectionObserver | null = null;
  private dwellTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private exposedNodeIds = new Set<string>();
  private vitalsReported = false;
  private vitalsMetrics: { ttfb?: number; fcp?: number; lcp?: number; cls: number } = { cls: 0 };
  private perfObservers: PerformanceObserver[] = [];

  private readonly onVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      this.reportVitalsOnce();
      this.flush();
    }
  };

  constructor(options: TrackerOptions) {
    this.endpoint = options.endpoint;
    this.pageId = options.pageId;
    this.releaseId = options.releaseId;
    this.userId = options.userId;
    this.batchSize = options.batchSize ?? 10;
    this.flushIntervalMs = options.flushIntervalMs ?? 5000;
    this.exposureRatioThreshold = options.exposureRatioThreshold ?? 0.5;
    this.exposureDwellMs = options.exposureDwellMs ?? 500;
    this.customTransport = options.transport;

    this.flushTimer = setInterval(() => this.flush(), this.flushIntervalMs);

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibilityChange);
    }
  }

  public enqueue(eventType: TelemetryEventType, metricsJson?: Record<string, unknown>): void {
    this.queue.push({
      pageId: this.pageId,
      releaseId: this.releaseId,
      eventType,
      userId: this.userId,
      metricsJson,
      timestamp: Date.now(),
    });

    if (this.queue.length >= this.batchSize) {
      this.flush();
    }
  }

  public trackPV(extra?: Record<string, unknown>): void {
    this.enqueue('pv', extra);
  }

  public trackClick(nodeId: string, extra?: Record<string, unknown>): void {
    this.enqueue('click', { nodeId, ...extra });
  }

  public trackClaim(couponId: string, status: string): void {
    this.enqueue('claim', { couponId, status });
  }

  /**
   * 处理 IntersectionObserver 回调条目（拆分为独立方法以便高保真单测验证 50% + 500ms 状态机）
   */
  public handleIntersectionEntries(
    entries: Array<{
      intersectionRatio: number;
      target: { getAttribute(name: string): string | null };
    }>,
  ): void {
    for (const entry of entries) {
      const nodeId = entry.target.getAttribute('data-node-id');
      if (!nodeId || nodeId === 'root' || this.exposedNodeIds.has(nodeId)) {
        continue;
      }

      const nodeType = entry.target.getAttribute('data-node-type') ?? 'Unknown';

      if (entry.intersectionRatio >= this.exposureRatioThreshold) {
        if (!this.dwellTimers.has(nodeId)) {
          const timer = setTimeout(() => {
            this.dwellTimers.delete(nodeId);
            this.exposedNodeIds.add(nodeId);
            this.enqueue('expose', {
              nodeId,
              nodeType,
              dwellMs: this.exposureDwellMs,
            });
          }, this.exposureDwellMs);
          this.dwellTimers.set(nodeId, timer);
        }
      } else {
        // 停留不足 500ms 滑出视口 50% 阈值，立即取消计时，不计入有效曝光！
        const existingTimer = this.dwellTimers.get(nodeId);
        if (existingTimer !== undefined) {
          clearTimeout(existingTimer);
          this.dwellTimers.delete(nodeId);
        }
      }
    }
  }

  /**
   * 全局共享单个 IntersectionObserver 监听页面上所有带 `[data-node-id]` 的营销组件
   */
  public observeExposures(rootElement?: ParentNode): void {
    if (typeof IntersectionObserver === 'undefined' || typeof document === 'undefined') {
      return;
    }

    this.intersectionObserver?.disconnect();
    this.intersectionObserver = new IntersectionObserver(
      (entries) => this.handleIntersectionEntries(entries),
      { threshold: [0, this.exposureRatioThreshold, 1] },
    );

    const scope = rootElement ?? document;
    const targets = scope.querySelectorAll('[data-node-id]');
    targets.forEach((el) => {
      const id = el.getAttribute('data-node-id');
      if (id && id !== 'root') {
        this.intersectionObserver?.observe(el);
      }
    });
  }

  /**
   * 采集真实端侧性能指标（TTFB / FCP / LCP / CLS）
   */
  public observeWebVitals(): void {
    if (typeof window === 'undefined' || typeof PerformanceObserver === 'undefined') {
      return;
    }

    try {
      const navEntries = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
      const nav = navEntries[0];
      if (nav) {
        this.vitalsMetrics.ttfb = Math.max(0, Math.round(nav.responseStart - nav.requestStart));
      }

      const paintObserver = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.name === 'first-contentful-paint') {
            this.vitalsMetrics.fcp = Math.round(entry.startTime);
          }
        }
      });
      paintObserver.observe({ type: 'paint', buffered: true });
      this.perfObservers.push(paintObserver);

      const lcpObserver = new PerformanceObserver((list) => {
        const entries = list.getEntries();
        const last = entries[entries.length - 1];
        if (last) {
          this.vitalsMetrics.lcp = Math.round(last.startTime);
        }
      });
      lcpObserver.observe({ type: 'largest-contentful-paint', buffered: true });
      this.perfObservers.push(lcpObserver);

      const clsObserver = new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as Array<
          PerformanceEntry & { value?: number; hadRecentInput?: boolean }
        >) {
          if (!entry.hadRecentInput && typeof entry.value === 'number') {
            this.vitalsMetrics.cls = Number((this.vitalsMetrics.cls + entry.value).toFixed(4));
          }
        }
      });
      clsObserver.observe({ type: 'layout-shift', buffered: true });
      this.perfObservers.push(clsObserver);

      // 首屏稳定 2.5s 后主动上报一次 Web Vitals 快照，避免用户一直停留在当前页未触发 hidden 时大盘无性能数据
      setTimeout(() => this.reportVitalsOnce(), 2500);
    } catch {
      // 部分旧内核不支持特定 entryType 时静默降级，绝不影响业务主流程
    }
  }

  private reportVitalsOnce(): void {
    if (this.vitalsReported) return;
    if (
      this.vitalsMetrics.ttfb === undefined &&
      this.vitalsMetrics.fcp === undefined &&
      this.vitalsMetrics.lcp === undefined
    ) {
      return;
    }
    this.vitalsReported = true;
    this.enqueue('vitals', { ...this.vitalsMetrics });
  }

  public flush(): void {
    if (this.queue.length === 0) return;

    const batch = this.queue.splice(0, this.queue.length);
    const body = JSON.stringify({ events: batch });

    if (this.customTransport) {
      this.customTransport(this.endpoint, body);
      return;
    }

    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([body], { type: 'application/json' });
      const queued = navigator.sendBeacon(this.endpoint, blob);
      if (queued) return;
    }

    if (typeof fetch === 'function') {
      void fetch(this.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: true,
      }).catch(() => {});
    }
  }

  public destroy(): void {
    if (this.flushTimer !== null) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    for (const timer of this.dwellTimers.values()) {
      clearTimeout(timer);
    }
    this.dwellTimers.clear();
    this.intersectionObserver?.disconnect();
    for (const obs of this.perfObservers) {
      obs.disconnect();
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
    }
    this.flush();
  }
}
