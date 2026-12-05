import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';

// 自动加载仓库根目录与包目录 .env（不覆盖已显式传入的环境变量）
const __dirname = dirname(fileURLToPath(import.meta.url));
for (const envCandidate of [resolve(__dirname, '../../../.env'), resolve(__dirname, '../.env')]) {
  if (!existsSync(envCandidate)) continue;
  for (const rawLine of readFileSync(envCandidate, 'utf-8').split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1).trim().replace(/^['"]|['"]$/g, '');
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: ['log', 'warn', 'error'],
  });

  app.enableCors({
    origin: true,
    credentials: true,
  });
  app.useBodyParser('json', { limit: '15mb' });

  const port = Number(process.env.CORE_SERVER_PORT || 4000);
  await app.listen(port);
  console.log(
    `🚀 [core-server] Dual-Agent Verification & Eval API listening on http://localhost:${port} (zero-Docker local storage)`,
  );
}

void bootstrap();
