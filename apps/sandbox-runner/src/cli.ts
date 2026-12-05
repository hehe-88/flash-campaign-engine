import { runSandboxRequest, type SandboxRequest } from './verifier.js';

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  try {
    const raw = await readStdin();
    if (!raw.trim()) {
      process.stdout.write(
        JSON.stringify({ ok: false, stage: 'ast_check', error: 'Empty stdin payload', durationMs: 0 }),
      );
      process.exitCode = 1;
      return;
    }
    const req = JSON.parse(raw) as SandboxRequest;
    const res = await runSandboxRequest(req);
    process.stdout.write(JSON.stringify(res));
    if (!res.ok) process.exitCode = 1;
  } catch (err) {
    process.stdout.write(
      JSON.stringify({
        ok: false,
        stage: 'verify',
        error: err instanceof Error ? err.message : String(err),
        durationMs: 0,
      }),
    );
    process.exitCode = 1;
  }
}

void main();
