import http from 'k6/http';
import { check } from 'k6';

export const options = {
  scenarios: {
    seckill_burst: {
      executor: 'per-vu-iterations',
      vus: 100,
      iterations: 5,
      maxDuration: '30s',
    },
  },
  thresholds: {
    http_req_duration: ['p(99)<50'],
  },
};

export default function () {
  const userId = `k6_user_${__VU}_${__ITER}`;
  const idemKey = `k6_idem_${__VU}_${__ITER}_${Date.now()}`;

  const res = http.post(
    'http://localhost:4000/api/coupons/coupon_ny_50/claim',
    JSON.stringify({ userId }),
    {
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idemKey,
      },
    },
  );

  check(res, {
    'status is 201 or 200': (r) => r.status === 200 || r.status === 201,
  });
}
