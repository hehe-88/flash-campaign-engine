import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const __dirname = dirname(fileURLToPath(import.meta.url));
const serverRoot = resolve(__dirname, '../..');
const schemaPath = resolve(serverRoot, 'prisma/schema.prisma');

function extractModelBlock(source: string, modelName: string): string {
  const regex = new RegExp(`model\\s+${modelName}\\s*\\{([\\s\\S]*?)\\n\\}`, 'm');
  const match = source.match(regex);
  return match?.[1] ?? '';
}

describe('@flash/core-server Prisma Schema & InnoDB Index Modeling', () => {
  it('Baseline: passes `prisma validate` and defines Page pointer table', () => {
    const schemaSource = readFileSync(schemaPath, 'utf-8');
    expect(() => {
      execFileSync('pnpm', ['exec', 'prisma', 'validate'], {
        cwd: serverRoot,
        stdio: 'pipe',
      });
    }).not.toThrow();

    const pageBlock = extractModelBlock(schemaSource, 'Page');
    expect(pageBlock).toMatch(/slug\s+String[^\n]*@unique/);
    expect(pageBlock).toMatch(/draftSchema\s+Json/);
    expect(pageBlock).toMatch(/activeReleaseId\s+String\?/);
    expect(pageBlock).toMatch(/grayReleaseId\s+String\?/);
  });

  it('Task 2.1: PageRelease enforces immutable snapshot fields and @@unique([pageId, versionNum])', () => {
    const schemaSource = readFileSync(schemaPath, 'utf-8');
    const block = extractModelBlock(schemaSource, 'PageRelease');
    expect(block).toMatch(/versionNum\s+Int/);
    expect(block).toMatch(/schemaSnapshot\s+Json/);
    expect(block).toMatch(/staticHtmlPath\s+String\?/);
    expect(block).toMatch(/@@unique\(\[\s*pageId\s*,\s*versionNum\s*\]\)/);
  });

  it('Task 2.2: Coupon stores integer cents, stock fields, time window, and @@index([pageId])', () => {
    const schemaSource = readFileSync(schemaPath, 'utf-8');
    const block = extractModelBlock(schemaSource, 'Coupon');
    expect(block).toMatch(/discountCents\s+Int/);
    expect(block).toMatch(/thresholdCents\s+Int/);
    expect(block).toMatch(/totalStock\s+Int/);
    expect(block).toMatch(/remainingStock\s+Int/);
    expect(block).toMatch(/perUserLimit\s+Int/);
    expect(block).toMatch(/startAt\s+DateTime/);
    expect(block).toMatch(/endAt\s+DateTime/);
    expect(block).toMatch(/@@index\(\[\s*pageId\s*\]\)/);
  });

  it('Task 2.3: CouponClaim uses BigInt auto-increment PK, @unique idempotencyKey, and @@unique([couponId, userId])', () => {
    const schemaSource = readFileSync(schemaPath, 'utf-8');
    const block = extractModelBlock(schemaSource, 'CouponClaim');
    expect(block).toMatch(/id\s+BigInt[^\n]*@id[^\n]*@default\(autoincrement\(\)\)/);
    expect(block).toMatch(/couponId\s+String/);
    expect(block).toMatch(/userId\s+String/);
    expect(block).toMatch(/idempotencyKey\s+String[^\n]*@unique/);
    expect(block).toMatch(/@@unique\(\[\s*couponId\s*,\s*userId\s*\]\)/);
  });

  it('Task 2.4: TelemetryEvent uses BigInt PK and leftmost-prefix composite index @@index([pageId, releaseId, eventType, createdAt])', () => {
    const schemaSource = readFileSync(schemaPath, 'utf-8');
    const block = extractModelBlock(schemaSource, 'TelemetryEvent');
    expect(block).toMatch(/id\s+BigInt[^\n]*@id[^\n]*@default\(autoincrement\(\)\)/);
    expect(block).toMatch(/pageId\s+String/);
    expect(block).toMatch(/releaseId\s+String/);
    expect(block).toMatch(/eventType\s+String/);
    expect(block).toMatch(/metricsJson\s+Json\?/);
    expect(block).toMatch(/createdAt\s+DateTime/);
    expect(block).toMatch(
      /@@index\(\[\s*pageId\s*,\s*releaseId\s*,\s*eventType\s*,\s*createdAt\s*\]\)/,
    );
  });
});
