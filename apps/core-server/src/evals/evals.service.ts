import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from '@flash/schema-protocol';
import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import { LocalStoreService, REPO_ROOT } from '../storage/local-store.service.js';

const execFileAsync = promisify(execFile);

const evalMetricSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  value: z.union([z.number(), z.string(), z.boolean()]),
  target: z.string().optional(),
  passed: z.boolean(),
  detail: z.string().optional(),
});

const evalStageSchema = z.object({
  stage: z.number().int().min(1).max(4),
  name: z.string().min(1),
  passed: z.boolean(),
  durationMs: z.number().nonnegative(),
  metrics: z.array(evalMetricSchema),
});

export const createEvalRunSchema = z.object({
  suite: z.string().min(1).max(64),
  model: z.string().min(1).max(64).default('unknown'),
  overallPass: z.boolean(),
  passRate: z.number().min(0).max(100),
  totalMs: z.number().int().nonnegative(),
  stages: z.array(evalStageSchema),
  diagnosis: z.string().max(4000).optional(),
});

export type CreateEvalRunInput = z.infer<typeof createEvalRunSchema>;

@Injectable()
export class EvalsService {
  private runningEval = false;

  constructor(@Inject(LocalStoreService) private readonly store: LocalStoreService) {}

  createRun(raw: unknown) {
    const parsed = createEvalRunSchema.safeParse(raw);
    if (!parsed.success) {
      throw new BadRequestException({
        message: '评测报告格式无效',
        issues: parsed.error.issues,
      });
    }
    const d = parsed.data;
    return this.store.createEvalRun({
      suite: d.suite,
      model: d.model,
      overallPass: d.overallPass,
      passRate: d.passRate,
      totalMs: d.totalMs,
      stages: d.stages,
      diagnosis: d.diagnosis ?? null,
    });
  }

  listRuns(suite?: string, limit = 20) {
    return this.store.listEvalRuns(suite, limit);
  }

  getSummary() {
    const platformRuns = this.listRuns('dual-agent-eval', 15);
    const legacyPlatformRuns = platformRuns.length ? [] : this.listRuns('platform-4stage', 10);
    const activeRuns = platformRuns.length ? platformRuns : legacyPlatformRuns;
    const publishRuns = this.listRuns('component-publish', 20);
    const pages = this.store.listPages();

    const diffRatios: number[] = [];
    for (const run of publishRuns) {
      const stages = Array.isArray(run.stages)
        ? (run.stages as Array<{ metrics?: Array<{ key: string; value: unknown }> }>)
        : [];
      for (const st of stages) {
        const m = st.metrics?.find((x) => x.key === 'editDiffRatio');
        if (m && typeof m.value === 'number') diffRatios.push(m.value);
      }
    }
    const avgDevEditDiffRatio = diffRatios.length
      ? Number((diffRatios.reduce((s, v) => s + v, 0) / diffRatios.length).toFixed(1))
      : null;

    return {
      latestPlatformRun: activeRuns[0] ?? null,
      recentPlatformRuns: activeRuns,
      recentComponentPublishes: publishRuns.slice(0, 10),
      onlineMetrics: {
        totalSessions: pages.length,
        publishedComponentRuns: publishRuns.length,
        avgDevEditDiffRatio,
        evalRunCount: activeRuns.length,
      },
      isRunning: this.runningEval,
    };
  }

  async triggerPlatformEval() {
    if (this.runningEval) {
      throw new ConflictException('已有基准评测正在运行中，请稍候…');
    }
    this.runningEval = true;
    try {
      const port = process.env.CORE_SERVER_PORT || '4000';
      const { stdout, stderr } = await execFileAsync(
        'pnpm',
        ['--filter', '@flash/core-server', 'exec', 'tsx', 'scripts/run-platform-evals.ts'],
        {
          cwd: REPO_ROOT,
          timeout: 180_000,
          env: {
            ...process.env,
            CORE_API_BASE: process.env.CORE_API_BASE || `http://localhost:${port}/api`,
          },
        },
      ).catch((err: { stdout?: string; stderr?: string; message?: string }) => ({
        stdout: err.stdout ?? '',
        stderr: err.stderr ?? err.message ?? '',
      }));

      const summary = this.getSummary();
      return {
        latestRun: summary.latestPlatformRun,
        stdout: stdout.slice(-4000),
        stderr: stderr.slice(-2000),
      };
    } finally {
      this.runningEval = false;
    }
  }
}
