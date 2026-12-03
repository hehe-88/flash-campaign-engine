import { Body, Controller, Headers, Inject, Param, Post } from '@nestjs/common';
import { CouponsService } from './coupons.service.js';

@Controller('api/coupons')
export class CouponsController {
  constructor(@Inject(CouponsService) private readonly couponsService: CouponsService) {}

  @Post(':id/claim')
  async claim(
    @Param('id') couponId: string,
    @Headers('idempotency-key') headerIdemKey: string | undefined,
    @Body() body: { userId?: string; idempotencyKey?: string },
  ) {
    const userId = body.userId || 'guest_demo_user';
    const idempotencyKey =
      headerIdemKey || body.idempotencyKey || `auto_${couponId}_${userId}_${Date.now()}`;

    return this.couponsService.claimCouponHighConcurrency({
      couponId,
      userId,
      idempotencyKey,
    });
  }

  @Post(':id/claim-db-direct')
  async claimDbDirect(
    @Param('id') couponId: string,
    @Headers('idempotency-key') headerIdemKey: string | undefined,
    @Body() body: { userId?: string; idempotencyKey?: string },
  ) {
    const userId = body.userId || 'guest_demo_user';
    const idempotencyKey =
      headerIdemKey || body.idempotencyKey || `db_${couponId}_${userId}_${Date.now()}`;

    return this.couponsService.claimCouponDirectDbBaseline({
      couponId,
      userId,
      idempotencyKey,
    });
  }

  @Post(':id/warmup')
  async warmup(
    @Param('id') couponId: string,
    @Body() body: { resetClaims?: boolean },
  ) {
    return this.couponsService.warmupCouponStock(couponId, Boolean(body?.resetClaims));
  }
}
