import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';

// 支持 Prisma BigInt 主键（如 coupon_claims.id / telemetry_events.id）安全序列化为 JSON
(BigInt.prototype as unknown as { toJSON: () => string }).toJSON = function () {
  return this.toString();
};

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: ['log', 'warn', 'error'],
  });

  // 支持 sendBeacon 发送 text/plain 载荷及跨域请求
  app.enableCors({
    origin: true,
    credentials: true,
  });
  app.useBodyParser('text', { limit: '1mb' });
  app.useBodyParser('json', { limit: '2mb' });

  const port = Number(process.env.CORE_SERVER_PORT || 4000);
  await app.listen(port);
  console.log(`🚀 [core-server] Control plane & high-concurrency gateway listening on http://localhost:${port}`);
}

void bootstrap();
