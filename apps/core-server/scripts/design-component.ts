// Local CLI wrapper around CodingAgentService (used for manual runs and batch evals).
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CodingAgentService } from '../src/design/coding-agent.service.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const args = process.argv.slice(2);
const [command, input] = args;

function flag(name: string) {
  return args.find((arg) => arg.startsWith('--' + name + '='))?.slice(name.length + 3);
}

async function main() {
  if (existsSync(join(root, '.env'))) process.loadEnvFile?.(join(root, '.env'));
  if (!input || !['generate', 'publish'].includes(command ?? '')) {
    throw new Error(
      '用法: pnpm design:component generate <任务.json> [--key=名称] [--version=1] [--template=details] | publish <组件名或TSX路径>',
    );
  }

  const service = new CodingAgentService();

  if (command === 'generate') {
    const file = resolve(root, input);
    const task = JSON.parse(readFileSync(file, 'utf8'));
    const res = await service.generate(task, {
      key: flag('key'),
      version: flag('version') ? Number(flag('version')) : undefined,
      template: flag('template'),
    });
    console.log(
      [
        `✅ Coding Agent 已生成组件草稿：${res.draftPath}（${res.attempts} 轮，耗时 ${res.totalMs} ms）`,
        `   - AST & tsc --strict：通过`,
        `   - 双态 SSR 门禁：${res.verification.ssrDualModePassed ? 'PASS' : 'FAIL'}`,
        `   - Prop 绑定灵敏度：${res.verification.propSensitivity.rate}% (${res.verification.propSensitivity.boundCount}/${res.verification.propSensitivity.total})`,
        `   - HappyDOM 交互冒烟：${res.verification.interactionSmoke.passed ? 'PASS' : 'INFO'} (${res.verification.interactionSmoke.detail})`,
        `👉 冻结入库命令：pnpm design:component publish ${res.key}`,
      ].join('\n'),
    );
  } else {
    const res = await service.publish(input);
    console.log(
      `✅ 已发布正式组件 ${res.type} -> ${res.publishedPath}（人工修改行占比 ${res.editDiffRatio}%，Prop 灵敏度 ${res.verification.propSensitivity.rate}%）`,
    );
    const apiBase = (process.env.CORE_API_BASE || 'http://localhost:4000/api').replace(/\/$/, '');
    try {
      await fetch(apiBase + '/evals/runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(2500),
        body: JSON.stringify({
          suite: 'component-publish',
          model: res.model,
          overallPass: res.verification.propSensitivity.unbound.length === 0,
          passRate: res.verification.propSensitivity.rate,
          totalMs: res.totalMs,
          stages: [
            {
              stage: 3,
              name: `组件冻结发布：${res.type}`,
              passed: res.verification.propSensitivity.unbound.length === 0,
              durationMs: res.totalMs,
              metrics: [
                {
                  key: 'attempts',
                  label: '生成重试轮数',
                  value: res.attempts,
                  target: '≤ 3',
                  passed: res.attempts <= 3,
                },
                {
                  key: 'propSensitivity',
                  label: 'Prop 绑定灵敏度 (%)',
                  value: res.verification.propSensitivity.rate,
                  target: '100%',
                  passed: res.verification.propSensitivity.unbound.length === 0,
                  detail: res.verification.propSensitivity.unbound.length
                    ? `未绑定: ${res.verification.propSensitivity.unbound.join(', ')}`
                    : '全部响应',
                },
                {
                  key: 'editDiffRatio',
                  label: '开发人工修改行占比 (%)',
                  value: res.editDiffRatio,
                  target: '越低越好',
                  passed: true,
                },
              ],
            },
          ],
        }),
      });
    } catch {
      // Ignore if core-server is not running
    }
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
