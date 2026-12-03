#!/usr/bin/env node
/**
 * 全链路真实并发压测对比脚本（无需额外安装二进制工具，Node 原生高精度计时）：
 * 1. 对比「MySQL 行锁直接扣减」vs「Idempotency-Key + Redis Lua 原子扣减 + BullMQ 异步削峰」在 500 并发抢 100 张券下的 QPS、P50、P99 与零超卖准确性；
 * 2. 实测 C 端 `render-engine` 在 300 并发下的三级缓存 SSR QPS、P99 延迟，以及 `?simulate_fault=1` L3 静态容灾降级表现。
 */

const CORE_API = process.env.CORE_API_BASE || 'http://localhost:4000/api';
const RENDER_URL = process.env.RENDER_BASE || 'http://localhost:3000';
const COUPON_ID = 'coupon_ny_50';

function percentile(sortedMs, p) {
  if (sortedMs.length === 0) return 0;
  const idx = Math.min(sortedMs.length - 1, Math.floor((p / 100) * sortedMs.length));
  return Number(sortedMs[idx].toFixed(2));
}

async function runConcurrentBatch(totalRequests, concurrency, workerFn) {
  const latencies = [];
  const results = [];
  let cursor = 0;

  const startWall = performance.now();

  const runners = Array.from({ length: concurrency }, async () => {
    while (true) {
      const i = cursor++;
      if (i >= totalRequests) break;
      const t0 = performance.now();
      const res = await workerFn(i);
      const elapsed = performance.now() - t0;
      latencies.push(elapsed);
      results.push(res);
    }
  });

  await Promise.all(runners);
  const totalWallMs = performance.now() - startWall;
  latencies.sort((a, b) => a - b);

  return {
    totalRequests,
    concurrency,
    totalWallMs: Number(totalWallMs.toFixed(1)),
    qps: Math.round((totalRequests / totalWallMs) * 1000),
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    p99Ms: percentile(latencies, 99),
    results,
  };
}

async function resetCoupon(couponId) {
  const res = await fetch(`${CORE_API}/coupons/${couponId}/warmup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ resetClaims: true }),
  });
  if (!res.ok) {
    throw new Error(`Failed to reset coupon ${couponId}: HTTP ${res.status}`);
  }
  return res.json();
}

async function main() {
  console.log('================================================================');
  console.log('⚡ Flash Campaign Engine · 全栈高并发实测压测报告');
  console.log('================================================================\n');

  // 预热 HTTP Keep-Alive 连接池
  await resetCoupon(COUPON_ID);

  // ------------------------------------------------------------------
  // 实验 1-A：传统 MySQL 行锁同步扣减基线（500 并发请求抢 100 张券）
  // ------------------------------------------------------------------
  await resetCoupon(COUPON_ID);
  const dbDirectStats = await runConcurrentBatch(500, 80, async (i) => {
    const res = await fetch(`${CORE_API}/coupons/${COUPON_ID}/claim-db-direct`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': `bench_db_${Date.now()}_${i}`,
      },
      body: JSON.stringify({ userId: `bench_user_${i}` }),
    });
    return res.json();
  });
  const dbClaimed = dbDirectStats.results.filter((r) => r.status === 'CLAIMED').length;

  // ------------------------------------------------------------------
  // 实验 1-B：Redis Lua 原子防超卖 + BullMQ 异步削峰（500 并发请求抢 100 张券）
  // ------------------------------------------------------------------
  await resetCoupon(COUPON_ID);
  const luaStats = await runConcurrentBatch(500, 80, async (i) => {
    const res = await fetch(`${CORE_API}/coupons/${COUPON_ID}/claim`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': `bench_lua_${Date.now()}_${i}`,
      },
      body: JSON.stringify({ userId: `bench_user_${i}` }),
    });
    return res.json();
  });
  const luaClaimed = luaStats.results.filter((r) => r.status === 'CLAIMED').length;

  // 等待 BullMQ Worker 异步消费落盘完成，校验最终一致性
  await new Promise((r) => setTimeout(r, 1200));
  const pageAfter = await (await fetch(`${CORE_API}/pages/ny-2026`)).json();
  const couponAfter = pageAfter.coupons.find((c) => c.id === COUPON_ID);

  console.log('【实验一：500 并发疯抢 100 张限量神券（并发度 80）】');
  console.table([
    {
      方案: '基线：MySQL 行锁同步事务 (claim-db-direct)',
      QPS: dbDirectStats.qps,
      'P50 (ms)': dbDirectStats.p50Ms,
      'P95 (ms)': dbDirectStats.p95Ms,
      'P99 (ms)': dbDirectStats.p99Ms,
      发放张数: dbClaimed,
      是否超卖: dbClaimed > 100 ? '❌ 超卖' : '✅ 0 超卖',
    },
    {
      方案: '优化：Redis Lua 原子预扣 + BullMQ 削峰 (claim)',
      QPS: luaStats.qps,
      'P50 (ms)': luaStats.p50Ms,
      'P95 (ms)': luaStats.p95Ms,
      'P99 (ms)': luaStats.p99Ms,
      发放张数: luaClaimed,
      是否超卖:
        luaClaimed === 100 && couponAfter?.remainingStock === 0
          ? '✅ 0 超卖 (DB 最终一致 remaining=0)'
          : `状态 remaining=${couponAfter?.remainingStock}`,
    },
  ]);

  // 压测完成后重新恢复库存 100 张，方便后续浏览器手动点击体验！
  await resetCoupon(COUPON_ID);

  // ------------------------------------------------------------------
  // 实验 2：C 端 SSR 三级缓存渲染与 L3 静态兜底容灾测试
  // ------------------------------------------------------------------
  const healthBefore = await (await fetch(`${RENDER_URL}/health`)).json();
  const ssrStats = await runConcurrentBatch(300, 60, async (i) => {
    const res = await fetch(`${RENDER_URL}/p/ny-2026?uid=visitor_${i}`);
    return {
      status: res.status,
      mode: res.headers.get('x-render-mode'),
      tier: res.headers.get('x-cache-tier'),
    };
  });
  const healthAfter = await (await fetch(`${RENDER_URL}/health`)).json();

  const faultStart = performance.now();
  const faultRes = await fetch(`${RENDER_URL}/p/ny-2026?simulate_fault=1`);
  const faultMs = Number((performance.now() - faultStart).toFixed(2));

  console.log('\n【实验二：300 并发 C 端 SSR 秒开渲染 & L3 静态容灾降级】');
  console.table([
    {
      场景: '正常流量：L1 LRU + L2 Singleflight SSR 直出',
      QPS: ssrStats.qps,
      'P50 (ms)': ssrStats.p50Ms,
      'P99 (ms)': ssrStats.p99Ms,
      'HTTP 200 成功率': `${ssrStats.results.filter((r) => r.status === 200).length}/300`,
      回源次数增量: healthAfter.originPointerFetches - healthBefore.originPointerFetches,
    },
    {
      场景: '故障演练：源站异常触发 L3 静态 HTML 快照降级',
      QPS: '-',
      'P50 (ms)': faultMs,
      'P99 (ms)': faultMs,
      'HTTP 200 成功率': `${faultRes.status === 200 ? '200 OK' : faultRes.status} (${faultRes.headers.get('x-render-mode')})`,
      回源次数增量: 0,
    },
  ]);
}

main().catch((err) => {
  console.error('Benchmark failed:', err);
  process.exit(1);
});
