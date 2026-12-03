import { Module } from '@nestjs/common';
import { AiController } from './ai/ai.controller.js';
import { CouponsController } from './coupons/coupons.controller.js';
import { CouponsService } from './coupons/coupons.service.js';
import { PrismaService } from './infra/prisma.service.js';
import { RedisService } from './infra/redis.service.js';
import { PagesController } from './pages/pages.controller.js';
import { PagesService } from './pages/pages.service.js';
import { SeedService } from './seed/seed.service.js';
import { TelemetryController } from './telemetry/telemetry.controller.js';

@Module({
  controllers: [PagesController, CouponsController, TelemetryController, AiController],
  providers: [PrismaService, RedisService, CouponsService, PagesService, SeedService],
})
export class AppModule {}
