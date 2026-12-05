import {
  componentTaskSchema,
  designContractSchema,
  designTaggedDraftType,
  designType,
  type CodingAttemptTrace,
  type CodingJobProgressEvent,
  type ComponentTask,
  type DesignContract,
} from '@flash/schema-protocol';
import {
  executeInSandbox,
  extractComponentFunctionFromSource,
  wrapComponentSource,
  type SandboxExecutionMode,
} from '@flash/sandbox-runner';
import {
  type ICodingJobRepository,
  type IMaterialRegistryRepository,
  type IObjectStorageService,
} from '@flash/core-server/ports';

export interface WorkerProcessorDeps {
  jobRepo: ICodingJobRepository;
  materialRepo: IMaterialRegistryRepository;
  objectStorage: IObjectStorageService;
  emitProgress: (event: CodingJobProgressEvent) => Promise<void>;
  sandboxMode?: SandboxExecutionMode;
  sandboxTimeoutMs?: number;
  llmComplete?: (
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
  ) => Promise<string>;
}

const PROTOCOL_RULES = [
  'Return ONLY a JSON object {"component":"function Component(props: Props): React.ReactElement { ... }"} with exactly one complete function declaration.',
  'React and type Props are injected by the wrapper; NEVER write import/export statements or extra top-level declarations.',
  'Use React.useState for local UI interactions. NEVER call eval, Function, fetch, require, process, or dangerouslySetInnerHTML.',
  'Maintain strict SSR compatibility: NEVER access window, document, or localStorage during initial render.',
  'Render EVERY field declared in contract.fields using exact props keys.',
].join(' ');

function buildDefaultContract(task: ComponentTask, nextVersion: number): DesignContract {
  const rawName = (task.componentName || task.name || 'GeneratedBlock').replace(/[^A-Za-z0-9]/g, '');
  const key = /^[A-Z]/.test(rawName)
    ? rawName.slice(0, 64)
    : `Block${rawName.slice(0, 58) || 'Item'}`;
  const fields: DesignContract['fields'] =
    task.suggestedProps && task.suggestedProps.length > 0
      ? task.suggestedProps.slice(0, 16).map((p, idx) => ({
          key: /^[a-z][A-Za-z0-9]*$/.test(p.key) ? p.key : `field${idx + 1}`,
          label: p.label || p.key,
          type: p.type === 'color' ? 'text' : p.type,
          sample:
            p.type === 'number'
              ? Number(p.sample) || 0
              : p.type === 'boolean'
                ? p.sample === 'true'
                : p.type === 'list'
                  ? p.sample
                    ? p.sample.split(/[,，|]/).map((s) => s.trim()).filter(Boolean)
                    : ['选项一', '选项二']
                  : p.sample || p.label || `示例${idx + 1}`,
          ...(p.helpText ? { helpText: p.helpText } : {}),
        }))
      : [
          {
            key: 'title',
            label: '主标题',
            type: 'text',
            sample: task.texts[0] || task.name || '活动标题',
          },
        ];

  return designContractSchema.parse({
    key,
    version: Math.max(1, nextVersion),
    title: task.name || key,
    purpose: task.requirement || `Figma 组件 ${key}`,
    matchKey: task.matchKey,
    fields,
  });
}

function buildOfflineDetailsComponent(contract: DesignContract): string {
  const firstKey = contract.fields[0]?.key ?? 'title';
  const restKeys = contract.fields.slice(1).map((f) => f.key);
  const renderExprs = restKeys.map(
    (k) => `<span>{Array.isArray(props.${k}) ? props.${k}.join(' / ') : String(props.${k})}</span>`,
  );
  return [
    'function Component(props: Props): React.ReactElement {',
    '  const [open, setOpen] = React.useState(false);',
    '  return (',
    '    <div style={{ padding: 14, borderRadius: 12, background: "#ffffff", border: "1px solid #e2e8f0" }}>',
    `      <div style={{ fontWeight: 600, fontSize: 15 }}>{String(props.${firstKey})}</div>`,
    `      <button type="button" onClick={() => setOpen((v) => !v)} style={{ marginTop: 8, padding: "4px 10px" }}>`,
    '        {open ? "收起详情" : "展开详情"}',
    '      </button>',
    '      {open && (',
    '        <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 4 }}>',
    ...renderExprs.map((e) => `          ${e}`),
    '        </div>',
    '      )}',
    '    </div>',
    '  );',
    '}',
  ].join('\n');
}

async function defaultLlmComplete(
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
): Promise<string> {
  const apiKey = process.env.LLM_API_KEY;
  if (!apiKey) {
    throw new Error('Worker 未配置 LLM_API_KEY（离线联调请传 template="details"）');
  }
  const base = (process.env.LLM_API_BASE || 'https://api.deepseek.com/v1').replace(/\/$/, '');
  const model = process.env.LLM_MODEL || 'deepseek-chat';
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      temperature: 0.1,
      response_format: { type: 'json_object' },
      messages,
    }),
    signal: AbortSignal.timeout(90000),
  });
  if (!res.ok) {
    throw new Error(`Coding Worker 模型调用失败: HTTP ${res.status}`);
  }
  const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  return json.choices?.[0]?.message?.content || '{}';
}

async function computeEmbeddingIfConfigured(text: string): Promise<number[] | undefined> {
  const apiKey = process.env.EMBEDDING_API_KEY || process.env.LLM_API_KEY;
  const model = process.env.EMBEDDING_MODEL;
  if (!apiKey || !model) return undefined;
  const base = (process.env.EMBEDDING_API_BASE || process.env.LLM_API_BASE || 'https://api.openai.com/v1').replace(
    /\/$/,
    '',
  );
  try {
    const res = await fetch(`${base}/embeddings`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, input: text.slice(0, 2000) }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return undefined;
    const data = (await res.json()) as { data?: Array<{ embedding?: number[] }> };
    return data.data?.[0]?.embedding;
  } catch {
    return undefined;
  }
}

/**
 * 独立执行面核心任务处理器：
 * 1. 不在 Worker 进程内执行任何 AI 生成代码，全部委派给隔离沙箱（sandbox-runner）
 * 2. 最多 3 轮 AST / tsc / 门禁报错自愈闭环
 * 3. 编译零依赖 ESM 上传 OSS，并原子写入物料注册中心与进度事件
 */
export async function processCodingJob(jobId: string, deps: WorkerProcessorDeps): Promise<void> {
  const job = await deps.jobRepo.getJob(jobId);
  if (!job) {
    throw new Error(`Coding job not found: ${jobId}`);
  }

  const startedAt = Date.now();
  const sandboxMode: SandboxExecutionMode =
    deps.sandboxMode ??
    ((process.env.SANDBOX_MODE as SandboxExecutionMode | undefined) || 'subprocess');
  const sandboxTimeoutMs = deps.sandboxTimeoutMs ?? Number(process.env.SANDBOX_TIMEOUT_MS ?? 15000);
  const llmComplete = deps.llmComplete ?? defaultLlmComplete;

  const emit = async (
    status: CodingJobProgressEvent['status'],
    stage: CodingJobProgressEvent['stage'],
    message: string,
    extra: Partial<CodingJobProgressEvent> = {},
  ) => {
    await deps.jobRepo.updateJob(jobId, { status, stage, ...('attempt' in extra && extra.attempt ? { attempts: extra.attempt } : {}) });
    await deps.emitProgress({
      jobId,
      status,
      stage,
      message,
      timestamp: new Date().toISOString(),
      ...extra,
    });
  };

  try {
    if (job.jobType === 'generate_draft') {
      const payload = job.payload as { task: unknown; template?: string };
      const task = componentTaskSchema.parse(payload.task);
      const baseRecord =
        task.action === 'modify_existing' && task.baseMaterialType
          ? await deps.materialRepo.getVersionByType(task.baseMaterialType)
          : null;
      const latestVer = await deps.materialRepo.getLatestPublishedVersionNumber(
        task.componentName || baseRecord?.componentKey || task.name,
      );
      const contract = buildDefaultContract(task, latestVer + 1);

      const traces: CodingAttemptTrace[] = [];
      const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
        { role: 'system', content: PROTOCOL_RULES },
        {
          role: 'user',
          content: JSON.stringify({
            action: task.action ?? 'create_new',
            contract,
            task: { name: task.name, requirement: task.requirement, texts: task.texts.slice(0, 30) },
            ...(baseRecord ? { baseSourceCode: baseRecord.sourceCode } : {}),
          }),
        },
      ];

      for (let attempt = 1; attempt <= 3; attempt++) {
        const attemptStart = Date.now();
        await emit('running', 'generating', `第 ${attempt}/3 轮生成组件代码`, { attempt });

        let rawComponent: string;
        if (payload.template === 'details') {
          rawComponent = buildOfflineDetailsComponent(contract);
        } else {
          const content = await llmComplete(messages);
          messages.push({ role: 'assistant', content });
          try {
            const parsed = JSON.parse(content) as { component?: unknown };
            rawComponent = typeof parsed.component === 'string' ? parsed.component : '';
          } catch {
            rawComponent = '';
          }
        }

        await emit('running', 'verifying', `第 ${attempt}/3 轮隔离沙箱校验与打包`, { attempt });
        const sandboxRes = await executeInSandbox(
          {
            mode: 'verify_and_bundle',
            contract,
            componentCode: rawComponent,
          },
          { mode: sandboxMode, timeoutMs: sandboxTimeoutMs },
        );

        if (!sandboxRes.ok || !sandboxRes.bundleCode || !sandboxRes.verification) {
          const failStage =
            sandboxRes.stage === 'ast_check'
              ? 'ast_check'
              : sandboxRes.stage === 'typecheck'
                ? 'typecheck'
                : 'typecheck';
          traces.push({
            attempt,
            stage: failStage,
            passed: false,
            durationMs: Date.now() - attemptStart,
            error: sandboxRes.error,
          });
          if (payload.template === 'details' || attempt === 3) {
            throw new Error(`沙箱门禁未通过 (${sandboxRes.stage}): ${sandboxRes.error}`);
          }
          messages.push({
            role: 'user',
            content: `Sandbox validation failed at ${sandboxRes.stage}: ${sandboxRes.error}. Fix and return ONLY JSON {"component":"function Component(props: Props): React.ReactElement { ... }"}.`,
          });
          continue;
        }

        traces.push({
          attempt,
          stage: 'passed',
          passed: true,
          durationMs: Date.now() - attemptStart,
        });

        await emit('running', 'uploading', '正在上传远程草稿 ESM 产物至对象存储', { attempt });
        const draftTag = `draft-${sandboxRes.contentHash8 ?? Date.now().toString(36)}`;
        const uploaded = await deps.objectStorage.putObject({
          key: `materials/drafts/${contract.key}/${draftTag}.mjs`,
          body: sandboxRes.bundleCode,
          contentType: 'application/javascript; charset=utf-8',
        });

        const fullSource = sandboxRes.fullSource ?? wrapComponentSource(contract, sandboxRes.componentCode!);
        const storedDraft = await deps.materialRepo.createDraftVersion({
          componentKey: contract.key,
          draftTag,
          baseType: task.baseMaterialType,
          manifest: contract,
          sourceCode: fullSource,
          bundleUrl: uploaded.cdnUrl,
          bundleIntegrity: sandboxRes.bundleIntegrity!,
          verification: sandboxRes.verification,
          createdBy: job.createdBy,
        });

        const totalMs = Date.now() - startedAt;
        await deps.jobRepo.updateJob(jobId, {
          status: 'succeeded',
          stage: 'ready',
          resultVersionId: storedDraft.id,
          result: {
            versionId: storedDraft.id,
            key: contract.key,
            draftType: designTaggedDraftType(contract.key, draftTag),
            draftTag,
            bundleUrl: uploaded.cdnUrl,
            bundleIntegrity: sandboxRes.bundleIntegrity,
            contract,
          },
          traces,
          verification: sandboxRes.verification,
          modelName: payload.template ? `template:${payload.template}` : process.env.LLM_MODEL || 'deepseek-chat',
          attempts: attempt,
          totalMs,
        });
        await emit('succeeded', 'ready', `远程草稿组件 ${storedDraft.type} 已就绪`, {
          attempt,
          resultVersionId: storedDraft.id,
          materialType: storedDraft.type,
          bundleUrl: uploaded.cdnUrl,
        });
        return;
      }
      throw new Error('达到最大重试次数仍未通过沙箱门禁');
    }

    if (job.jobType === 'publish_material') {
      const payload = job.payload as { draftVersionId?: string; editedSource?: string };
      if (!payload.draftVersionId) {
        throw new Error('publish_material 任务缺少 draftVersionId');
      }
      const draftRec = await deps.materialRepo.getVersionById(payload.draftVersionId);
      if (!draftRec) {
        throw new Error(`未找到待发布草稿版本: ${payload.draftVersionId}`);
      }

      const source = payload.editedSource ?? draftRec.sourceCode;
      const componentFn = extractComponentFunctionFromSource(source);
      const latestVer = await deps.materialRepo.getLatestPublishedVersionNumber(draftRec.componentKey);
      const nextVersion = Math.max(latestVer + 1, draftRec.manifest.version);
      const nextContract: DesignContract = { ...draftRec.manifest, version: nextVersion };

      await emit('running', 'verifying', `沙箱复验并编译正式版 ${nextContract.key}@${nextVersion}`);
      const sandboxRes = await executeInSandbox(
        {
          mode: 'verify_and_bundle',
          contract: nextContract,
          componentCode: componentFn,
          fullSource: source,
        },
        { mode: sandboxMode, timeoutMs: sandboxTimeoutMs },
      );
      if (!sandboxRes.ok || !sandboxRes.verification?.ssrDualModePassed || !sandboxRes.bundleCode) {
        throw new Error(`正式发布沙箱复验未通过: ${sandboxRes.error ?? 'SSR 门禁失败'}`);
      }

      await emit('running', 'uploading', `上传不可变正式产物 v${nextVersion} 至 CDN`);
      const uploaded = await deps.objectStorage.putObject({
        key: `materials/published/${nextContract.key}/v${nextVersion}.${sandboxRes.contentHash8}.mjs`,
        body: sandboxRes.bundleCode,
        contentType: 'application/javascript; charset=utf-8',
      });

      const embedText = `${nextContract.key} ${nextContract.title} ${nextContract.purpose} ${nextContract.fields.map((f) => `${f.label} ${f.helpText ?? ''}`).join(' ')}`;
      const embedding = await computeEmbeddingIfConfigured(embedText);

      const published = await deps.materialRepo.promoteToPublished({
        componentKey: nextContract.key,
        expectedVersion: nextVersion,
        manifest: nextContract,
        sourceCode: source,
        bundleUrl: uploaded.cdnUrl,
        bundleIntegrity: sandboxRes.bundleIntegrity!,
        verification: sandboxRes.verification,
        editDiffRatio: 0,
        embedding,
        publishedBy: job.createdBy,
      });

      const totalMs = Date.now() - startedAt;
      await deps.jobRepo.updateJob(jobId, {
        status: 'succeeded',
        stage: 'ready',
        resultVersionId: published.id,
        result: {
          versionId: published.id,
          key: published.componentKey,
          version: published.version,
          type: designType(nextContract),
          bundleUrl: uploaded.cdnUrl,
          bundleIntegrity: sandboxRes.bundleIntegrity,
        },
        verification: sandboxRes.verification,
        totalMs,
      });
      await emit('succeeded', 'ready', `正式组件 ${published.type} 发布成功`, {
        resultVersionId: published.id,
        materialType: published.type,
        bundleUrl: uploaded.cdnUrl,
      });
      return;
    }

    throw new Error(`不支持的任务类型: ${job.jobType}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await deps.jobRepo.updateJob(jobId, {
      status: 'failed',
      stage: 'failed',
      errorMessage: msg,
      totalMs: Date.now() - startedAt,
    });
    await emit('failed', 'failed', msg, { diagnostic: msg });
  }
}
