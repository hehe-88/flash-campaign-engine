import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FlashTracker } from '../index.js';

describe('@flash/tracker-sdk Valid Exposure & Batch Queue', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const mockElement = (nodeId: string, nodeType = 'CouponCard') => ({
    getAttribute(attr: string) {
      if (attr === 'data-node-id') return nodeId;
      if (attr === 'data-node-type') return nodeType;
      return null;
    },
  });

  it('ignores fast-scroll (< 500ms) and only records valid exposure (>= 50% ratio for >= 500ms) once per node', () => {
    const sentBatches: Array<Array<{ eventType: string; metricsJson?: Record<string, unknown> }>> = [];
    const tracker = new FlashTracker({
      endpoint: 'http://localhost:4000/api/telemetry/collect',
      pageId: 'p1',
      releaseId: 'r1',
      batchSize: 10,
      transport: (_url, body) => {
        sentBatches.push(JSON.parse(body).events);
      },
    });

    const bannerTarget = mockElement('banner_fast', 'Banner');
    const couponTarget = mockElement('cp_valid', 'CouponCard');

    // Enter viewport >= 50%
    tracker.handleIntersectionEntries([
      { intersectionRatio: 0.65, target: bannerTarget },
      { intersectionRatio: 0.8, target: couponTarget },
    ]);

    // After 250ms, user scrolls past banner_fast (< 50%), while cp_valid stays visible
    vi.advanceTimersByTime(250);
    tracker.handleIntersectionEntries([{ intersectionRatio: 0.2, target: bannerTarget }]);

    // Complete 500ms dwell window
    vi.advanceTimersByTime(300);

    // Re-entering cp_valid again should be deduplicated
    tracker.handleIntersectionEntries([{ intersectionRatio: 0.9, target: couponTarget }]);
    vi.advanceTimersByTime(600);

    tracker.flush();
    tracker.destroy();

    expect(sentBatches.length).toBe(1);
    expect(sentBatches[0]?.length).toBe(1);
    expect(sentBatches[0]?.[0]?.eventType).toBe('expose');
    expect(sentBatches[0]?.[0]?.metricsJson?.nodeId).toBe('cp_valid');
  });

  it('automatically flushes immediately when batchSize threshold (10) is reached', () => {
    let flushCount = 0;
    const tracker = new FlashTracker({
      endpoint: 'http://localhost:4000/api/telemetry/collect',
      pageId: 'p1',
      releaseId: 'r1',
      batchSize: 3,
      transport: () => {
        flushCount += 1;
      },
    });

    tracker.trackPV();
    tracker.trackClick('b1');
    expect(flushCount).toBe(0);

    tracker.trackClaim('c1', 'CLAIMED');
    expect(flushCount).toBe(1);

    tracker.destroy();
  });
});
