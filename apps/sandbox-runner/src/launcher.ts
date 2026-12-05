import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSandboxRequest, type SandboxRequest, type SandboxResponse } from './verifier.js';

export type SandboxExecutionMode = 'inprocess' | 'subprocess' | 'docker';

export interface SandboxLauncherOptions {
  mode?: SandboxExecutionMode;
  timeoutMs?: number;
  dockerImage?: string;
  dockerRuntime?: string;
  memoryLimit?: string;
  cpuLimit?: string;
  pidsLimit?: number;
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI_ENTRY = join(__dirname, 'cli.ts');
const require = createRequire(import.meta.url);

function spawnWithJsonStdio(
  command: string,
  args: string[],
  input: SandboxRequest,
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
): Promise<SandboxResponse> {
  const startedAt = Date.now();
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      resolve({
        ok: false,
        stage: 'verify',
        error: `沙箱执行超时（超过 ${timeoutMs}ms，已强制终止）`,
        durationMs: Date.now() - startedAt,
      });
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        ok: false,
        stage: 'verify',
        error: `拉起沙箱进程失败: ${err.message}`,
        durationMs: Date.now() - startedAt,
      });
    });

    child.on('close', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const stdout = Buffer.concat(stdoutChunks).toString('utf8').trim();
      const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
      try {
        const parsed = JSON.parse(stdout) as SandboxResponse;
        resolve(parsed);
      } catch {
        resolve({
          ok: false,
          stage: 'verify',
          error: stderr || stdout || '沙箱未返回有效 JSON 响应',
          durationMs: Date.now() - startedAt,
        });
      }
    });

    child.stdin.write(JSON.stringify(input));
    child.stdin.end();
  });
}

/**
 * 构建生产 Docker 无网隔离沙箱命令行参数（导出便于单元测试审计安全约束）
 */
export function buildDockerSandboxArgs(options: SandboxLauncherOptions = {}): string[] {
  const image = options.dockerImage ?? process.env.SANDBOX_DOCKER_IMAGE ?? 'flash/sandbox-runner:latest';
  const runtime = options.dockerRuntime ?? process.env.SANDBOX_DOCKER_RUNTIME;
  const memory = options.memoryLimit ?? process.env.SANDBOX_MEMORY_LIMIT ?? '512m';
  const cpus = options.cpuLimit ?? process.env.SANDBOX_CPU_LIMIT ?? '1.0';
  const pids = options.pidsLimit ?? Number(process.env.SANDBOX_PIDS_LIMIT ?? 64);

  const args = ['run', '--rm', '-i'];
  if (runtime) {
    args.push(`--runtime=${runtime}`);
  }
  args.push(
    '--network=none',
    '--read-only',
    '--tmpfs',
    '/tmp:rw,noexec,nosuid,size=64m',
    `--memory=${memory}`,
    `--memory-swap=${memory}`,
    `--cpus=${cpus}`,
    `--pids-limit=${pids}`,
    '--user=10001:10001',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    image,
  );
  return args;
}

/**
 * 统一沙箱调度入口：
 * - inprocess: 仅用于开发/单测快速执行
 * - subprocess: 剥离全部敏感环境变量的独立子进程 + 硬超时强杀
 * - docker: 生产级无网只读容器沙箱（支持 gVisor）
 */
export async function executeInSandbox(
  request: SandboxRequest,
  options: SandboxLauncherOptions = {},
): Promise<SandboxResponse> {
  const mode: SandboxExecutionMode =
    options.mode ??
    ((process.env.SANDBOX_MODE as SandboxExecutionMode | undefined) || 'subprocess');
  const timeoutMs = options.timeoutMs ?? Number(process.env.SANDBOX_TIMEOUT_MS ?? 15000);

  if (mode === 'inprocess') {
    return runSandboxRequest(request);
  }

  if (mode === 'docker') {
    const dockerArgs = buildDockerSandboxArgs(options);
    return spawnWithJsonStdio('docker', dockerArgs, request, timeoutMs, {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
    });
  }

  // subprocess 模式：显式剥离 DB/LLM/OSS 密钥，仅保留最小 PATH 与 NODE_ENV
  const tsxCli = require.resolve('tsx/cli');
  return spawnWithJsonStdio(
    process.execPath,
    [tsxCli, CLI_ENTRY],
    request,
    timeoutMs,
    {
      PATH: process.env.PATH,
      NODE_ENV: 'production',
      TMPDIR: process.env.TMPDIR,
    },
  );
}
