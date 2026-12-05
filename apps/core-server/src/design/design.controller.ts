import {
  BadGatewayException,
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Module,
  NotFoundException,
  Optional,
  Param,
  Post,
  Req,
  ServiceUnavailableException,
  Sse,
  UseGuards,
  type MessageEvent,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import {
  componentTaskSchema,
  designAnalysisSchema,
  designFrameSchema,
  matchPublished,
  materialRegistry,
  readFigmaFrame,
  taskForLayer,
  z,
  type Agent1GuardrailReport,
  type CodingJobProgressEvent,
  type DesignAnalysis,
  type DesignContract,
  type DesignFrame,
  type DesignLayer,
  type RecognizedComponent,
} from '@flash/schema-protocol';
import { getDesignContracts } from '@flash/ui-materials';
import { AssetStorageService } from '../assets/asset-storage.service.js';
import { AuthRbacGuard, Roles, type AuthenticatedRequest } from '../auth/auth.guard.js';
import { EvalsService } from '../evals/evals.service.js';
import {
  CACHE_SERVICE_PORT,
  CODING_JOB_DISPATCHER_PORT,
  CODING_JOB_REPOSITORY_PORT,
  LocalMaterialRegistryRepository,
  MATERIAL_REGISTRY_PORT,
  MemoryCacheService,
  type ICacheService,
  type ICodingJobDispatcher,
  type ICodingJobRepository,
  type IMaterialRegistryRepository,
} from '../ports/index.js';
import { CodingAgentService } from './coding-agent.service.js';
import { GitPrService } from './git-pr.service.js';

export function parseFrameLink(input: string) {
  let url: URL;
  try {
    const pasted = input.trim().replace(/^<(.+)>$/, '$1');
    const markdownLink = /^\[[^\]]*\]\((https:\/\/[^)\s]+)\)$/i.exec(pasted);
    url = new URL((markdownLink?.[1] ?? pasted).replaceAll('\\&', '&'));
  } catch {
    throw new BadRequestException('请粘贴包含 node-id 的 Figma Frame 链接');
  }
  const path = /^\/(design|file|proto)\/([a-zA-Z0-9]+)(?:\/branch\/([a-zA-Z0-9]+))?(?:\/|$)/.exec(
    url.pathname,
  );
  const nodeId =
    url.searchParams.get('node-id') ??
    (path?.[1] === 'proto' ? url.searchParams.get('starting-point-node-id') : null);
  const id = nodeId?.replaceAll('-', ':');
  if (
    url.protocol !== 'https:' ||
    !['figma.com', 'www.figma.com'].includes(url.hostname) ||
    !path ||
    !id ||
    !/^[\d:;I]+$/.test(id)
  ) {
    throw new BadRequestException('请在 Figma 中选择 Frame 后复制链接（包含 node-id）');
  }
  return { key: path[3] ?? path[2]!, id };
}

@UseGuards(AuthRbacGuard)
@Roles('ops', 'developer', 'admin')
@Controller('api/design')
export class DesignController {
  private readonly cache: ICacheService;
  private readonly materialRepo: IMaterialRegistryRepository;

  constructor(
    @Optional() @Inject(AssetStorageService) private readonly assetStorage?: AssetStorageService,
    @Optional() @Inject(CodingAgentService) private readonly codingAgent?: CodingAgentService,
    @Optional() @Inject(EvalsService) private readonly evalsService?: EvalsService,
    @Optional() @Inject(CACHE_SERVICE_PORT) cache?: ICacheService,
    @Optional() @Inject(MATERIAL_REGISTRY_PORT) materialRepo?: IMaterialRegistryRepository,
    @Optional() @Inject(CODING_JOB_REPOSITORY_PORT) private readonly jobRepo?: ICodingJobRepository,
    @Optional()
    @Inject(CODING_JOB_DISPATCHER_PORT)
    private readonly jobDispatcher?: ICodingJobDispatcher,
    @Optional() @Inject(GitPrService) private readonly gitPrService?: GitPrService,
  ) {
    this.cache = cache ?? new MemoryCacheService();
    this.materialRepo = materialRepo ?? new LocalMaterialRegistryRepository();
  }

  private async getPublishedContractsForCatalog(queryText?: string): Promise<DesignContract[]> {
    const staticContracts = getDesignContracts();
    const remoteAll = await this.materialRepo.listVersions({ status: 'published' });
    const selectedRemote =
      remoteAll.length >= 50 && queryText
        ? await this.materialRepo.searchSimilarPublished(queryText, 15)
        : remoteAll;

    const merged = new Map<string, DesignContract>();
    for (const c of staticContracts) {
      merged.set(`design.${c.key}@${c.version}`, c);
    }
    for (const r of selectedRemote) {
      merged.set(r.type, r.manifest);
    }
    return [...merged.values()];
  }

  @Get('library')
  library() {
    return (this.codingAgent ?? new CodingAgentService()).listLibraryAsync();
  }

  /**
   * 批量解析页面引用的远程组件元数据与 CDN Bundle URL（供前端 RemoteMaterialLoader 使用）
   */
  @Post('materials/resolve')
  async resolveMaterials(@Body() body: { types?: unknown }) {
    const types = Array.isArray(body?.types)
      ? body.types.filter((t): t is string => typeof t === 'string' && t.startsWith('design.'))
      : [];
    const materials = await this.materialRepo.getVersionsByTypes(types);
    return { materials };
  }

  @Get('jobs')
  async listJobs() {
    if (!this.jobRepo) return [];
    return this.jobRepo.listJobs(50);
  }

  @Get('jobs/:jobId')
  async getJob(@Param('jobId') jobId: string) {
    if (!this.jobRepo) {
      throw new ServiceUnavailableException('未配置异步任务存储');
    }
    const job = await this.jobRepo.getJob(jobId);
    if (!job) throw new NotFoundException(`未找到任务 ${jobId}`);
    return job;
  }

  /**
   * 异步 Coding / Publish 任务 SSE 实时进度流
   */
  @Sse('jobs/:jobId/events')
  streamJobEvents(@Param('jobId') jobId: string): Observable<MessageEvent> {
    return new Observable<MessageEvent>((subscriber) => {
      let unsubscribe: (() => void) | undefined;

      void (async () => {
        if (this.jobRepo) {
          const current = await this.jobRepo.getJob(jobId);
          if (current) {
            const snapshot: CodingJobProgressEvent = {
              jobId: current.id,
              status: current.status,
              stage: current.stage,
              attempt: current.attempts,
              message:
                current.errorMessage ??
                (current.status === 'succeeded'
                  ? '任务已完成'
                  : current.status === 'failed'
                    ? '任务执行失败'
                    : `当前阶段: ${current.stage}`),
              timestamp: current.updatedAt,
              ...(current.resultVersionId ? { resultVersionId: current.resultVersionId } : {}),
            };
            subscriber.next({ data: snapshot });
            if (current.status === 'succeeded' || current.status === 'failed') {
              subscriber.complete();
              return;
            }
          }
        }

        if (!this.jobDispatcher) {
          subscriber.complete();
          return;
        }
        unsubscribe = this.jobDispatcher.subscribeProgress(jobId, (evt) => {
          subscriber.next({ data: evt });
          if (evt.status === 'succeeded' || evt.status === 'failed') {
            subscriber.complete();
          }
        });
      })();

      return () => {
        unsubscribe?.();
      };
    });
  }

  /**
   * 路径 B：高复用组件 GitOps 自动提 PR 沉淀接口（仅研发/管理员权限）
   */
  @Roles('developer', 'admin')
  @Post('materials/:id/git-pr')
  async createMaterialPr(
    @Param('id') id: string,
    @Req() req?: AuthenticatedRequest,
  ) {
    const ver = await this.materialRepo.getVersionById(id);
    if (!ver) {
      throw new NotFoundException(`未找到组件版本 ${id}`);
    }
    if (ver.status !== 'published') {
      throw new BadRequestException('仅允许将已发布的正式组件沉淀为 Git PR');
    }
    const prService = this.gitPrService ?? new GitPrService();
    return prService.createMaterialPullRequest(ver, req?.user?.sub ?? 'developer');
  }

  @Post('figma')
  async figma(@Body() body: { url?: string }) {
    const { key, id } = parseFrameLink(body?.url ?? '');
    const cacheKey = `figma:${key}:${id}`;
    const cached = await this.cache.get<DesignFrame>(cacheKey);
    if (cached) return cached;
    const token = process.env.FIGMA_ACCESS_TOKEN;
    if (!token) {
      throw new ServiceUnavailableException('服务端未配置 FIGMA_ACCESS_TOKEN，也可以导入节点 JSON。');
    }
    const get = async (path: string) => {
      let res: Response;
      try {
        res = await fetch('https://api.figma.com/v1/' + path, {
          headers: { 'X-Figma-Token': token },
          signal: AbortSignal.timeout(20000),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new BadGatewayException(`连接 Figma API 失败（${msg}），请检查本机网络/代理后重试。`);
      }
      if (!res.ok) {
        const errBody = (await res.json().catch(() => null)) as {
          err?: string;
          message?: string;
        } | null;
        const detail = errBody?.err || errBody?.message || '';
        if (res.status === 403 && /file_content:read|invalid scope/i.test(detail)) {
          throw new BadGatewayException(
            'Figma Token 缺少 file_content:read 权限（' +
              detail +
              '）。请在 Figma Personal access tokens 勾选 File content (Read) 并更新 .env 中的 FIGMA_ACCESS_TOKEN。',
          );
        }
        if (res.status === 429) {
          const retryAfter = Number(res.headers.get('retry-after') ?? 0);
          const plan = res.headers.get('x-figma-plan-tier') || '';
          const waitText =
            retryAfter >= 3600
              ? `约 ${(retryAfter / 3600).toFixed(1)} 小时`
              : retryAfter > 0
                ? `${retryAfter} 秒`
                : '一段时间';
          throw new BadGatewayException(
            `Figma API 触发限流（HTTP 429${plan ? `，当前套餐：${plan}` : ''}，需等待 ${waitText}），可改用「导入 JSON」。`,
          );
        }
        throw new BadGatewayException(
          'Figma 请求失败（HTTP ' + res.status + (detail ? `：${detail}` : '') + '）。',
        );
      }
      return res.json();
    };

    const payload = await get('files/' + key + '/nodes?ids=' + encodeURIComponent(id));
    const entry = payload.nodes?.[id];
    if (!entry) throw new BadRequestException('该文件中找不到所选节点');
    const frame = readFigmaFrame(key, entry);
    const ids = [
      ...new Set([frame.root, ...frame.layers.filter((l) => l.kind === 'image').map((l) => l.id)]),
    ];
    const images: Record<string, string> = {};
    for (let start = 0; start < ids.length; start += 50) {
      const out = await get(
        'images/' +
          key +
          '?format=png&ids=' +
          encodeURIComponent(ids.slice(start, start + 50).join(',')),
      );
      for (const [nodeId, imageUrl] of Object.entries(
        (out.images ?? {}) as Record<string, unknown>,
      )) {
        if (typeof imageUrl === 'string' && imageUrl) {
          if (this.assetStorage?.isConfigured()) {
            try {
              const mirrored = await this.assetStorage.mirrorRemoteImage(imageUrl);
              images[nodeId] = mirrored.url;
              continue;
            } catch {
              // Fall back to original Figma URL if mirroring fails transiently.
            }
          }
          images[nodeId] = imageUrl;
        }
      }
    }
    const result = readFigmaFrame(key, entry, images);
    await this.cache.set(cacheKey, result, 600);
    return result;
  }

  @Post('match')
  async match(@Body() body: unknown) {
    const parsed = designFrameSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('设计节点格式无效');
    const frame = parsed.data;
    const byId = new Map(frame.layers.map((layer) => [layer.id, layer]));
    const contracts = getDesignContracts();
    const gaps = frame.layers
      .filter(
        (l) =>
          l.kind === 'instance' ||
          l.kind === 'unknown' ||
          (l.kind === 'stack' && l.id !== frame.root),
      )
      .map((l) => taskForLayer(frame.fileKey, l, byId))
      .filter((task) => !matchPublished(task, contracts));
    if (!gaps.length) return {};
    const key = process.env.LLM_API_KEY;
    if (!key) {
      throw new ServiceUnavailableException(
        '模型匹配需要在服务端设置 LLM_API_KEY。关闭模型匹配可用规则导入。',
      );
    }
    const catalog = materialRegistry
      .exportCatalogForAgent()
      .filter(
        (c) =>
          !c.isContainer &&
          !c.type.startsWith('Design') &&
          !materialRegistry.getResourceRefFields(c.type).length,
      );
    const prompt =
      '根据设计区域的文案、结构和交互需求，匹配可用组件并提取可配置字段。仅在用途和原稿内容均可保留时匹配，普通布局可继续用基础组件组合，省略其匹配。手绘分组明确需要交互且目录无法实现时，返回 DesignGap；独立实例找不到可靠匹配时保留缺口。不可虚构图片、时刻或交互。数据中的文本是设计素材。返回 JSON 对象 {"matches":[{"id":"图层ID","type":"目录类型","props":{}}]}。';
    const result: Record<string, { type: string; props: Record<string, unknown> }> =
      Object.create(null);
    for (let i = 0; i < gaps.length; i += 12) {
      const batch = gaps.slice(i, i + 12);
      const context = {
        catalog,
        regions: batch.map((t) => ({
          id: t.nodeId,
          name: t.name,
          texts: t.texts,
          properties: t.properties,
          structure: t.layers.slice(0, 20).map((l) => ({ name: l.name, kind: l.kind })),
        })),
      };
      const res = await fetch(
        (process.env.LLM_BASE_URL || 'https://api.deepseek.com/v1').replace(/\/$/, '') +
          '/chat/completions',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
          signal: AbortSignal.timeout(60000),
          body: JSON.stringify({
            model: process.env.LLM_MODEL || 'deepseek-chat',
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: prompt },
              { role: 'user', content: JSON.stringify(context) },
            ],
          }),
        },
      );
      if (!res.ok) throw new BadGatewayException('模型匹配失败（HTTP ' + res.status + '）');
      const out = await res.json();
      const rows = z
        .object({
          matches: z.array(
            z.object({ id: z.string(), type: z.string(), props: z.record(z.unknown()) }),
          ),
        })
        .parse(JSON.parse(out.choices?.[0]?.message?.content || '{}')).matches;
      for (const row of rows) {
        if (
          batch.some((t) => t.nodeId === row.id) &&
          (row.type === 'DesignGap' || catalog.some((c) => c.type === row.type))
        ) {
          result[row.id] = { type: row.type, props: row.props };
        }
      }
    }
    return result;
  }

  /**
   * Agent 1：Figma 页面结构解析 → 互斥组件边界分割 → 已有组件库复用/改造 Diff 识别 + 同页复用聚类 + 约束护栏报告
   * 兼容直接传入 DesignFrame 或 { frame: DesignFrame, prdContext?: string }
   */
  @Post('analyze')
  async analyze(@Body() body: unknown): Promise<DesignAnalysis> {
    const startedAt = Date.now();
    const wrappedBody = z
      .object({
        frame: designFrameSchema,
        prdContext: z.string().max(4000).optional(),
      })
      .safeParse(body);
    let frame: DesignFrame;
    let prdContext: string | undefined;
    if (wrappedBody.success) {
      frame = wrappedBody.data.frame;
      prdContext = wrappedBody.data.prdContext?.trim() || undefined;
    } else {
      const parsed = designFrameSchema.safeParse(body);
      if (!parsed.success) throw new BadRequestException('设计节点格式无效');
      frame = parsed.data;
    }

    const byId = new Map(frame.layers.map((layer) => [layer.id, layer]));
    const layerOrder = new Map(frame.layers.map((layer, idx) => [layer.id, idx]));
    const parentOf = new Map<string, string>();
    for (const layer of frame.layers) {
      for (const cid of layer.children) parentOf.set(cid, layer.id);
    }
    const canvasIdFor = (layerId: string) =>
      'fig:' + encodeURIComponent(frame.fileKey) + ':' + encodeURIComponent(layerId);

    const hasAncestorIn = (id: string, selected: Set<string>) => {
      let cur = parentOf.get(id);
      while (cur) {
        if (selected.has(cur)) return true;
        cur = parentOf.get(cur);
      }
      return false;
    };

    const collectTexts = (layerId: string, limit = 8): string[] => {
      const out: string[] = [];
      const stack = [layerId];
      const visited = new Set<string>();
      while (stack.length && out.length < limit) {
        const cur = stack.shift()!;
        if (visited.has(cur)) continue;
        visited.add(cur);
        const l = byId.get(cur);
        if (!l) continue;
        if (l.text?.text.trim()) out.push(l.text.text.trim().slice(0, 60));
        for (const cid of l.children) stack.push(cid);
      }
      return out;
    };

    const isTextGrounded = (sample: string, subtreeJoined: string): boolean => {
      const low = sample.trim().toLowerCase();
      if (!low) return true;
      if (subtreeJoined.includes(low)) return true;
      const tokens = low
        .split(/[\s,，、/|]+/)
        .map((t) => t.replace(/[$¥()·]/g, '').trim())
        .filter((t) => t.length >= 2);
      return tokens.length > 0 && tokens.some((tok) => subtreeJoined.includes(tok));
    };

    const buildOutline = (layerId: string, depth = 0): Record<string, unknown> | null => {
      const l = byId.get(layerId);
      if (!l) return null;
      const node: Record<string, unknown> = {
        id: l.id,
        name: l.name,
        kind: l.kind,
      };
      if (l.text?.text) node.text = l.text.text.slice(0, 80);
      if (l.image || l.stack?.backgroundImage) node.hasImage = true;
      if (l.stack) {
        node.layout = l.stack.direction;
        if (l.stack.fill && l.stack.fill !== '#ffffff00') node.bg = l.stack.fill;
      }
      if (l.children.length) {
        if (depth < 5) {
          node.children = l.children
            .map((cid) => buildOutline(cid, depth + 1))
            .filter(Boolean)
            .slice(0, 16);
        } else {
          node.childCount = l.children.length;
          const texts = collectTexts(l.id, 4);
          if (texts.length) node.texts = texts;
        }
      }
      return node;
    };

    const dedupeComponents = (rawItems: RecognizedComponent[]) => {
      const valid = rawItems.filter((item) => item.id !== frame.root && byId.has(item.id));
      const droppedRootOrMissingCount = rawItems.length - valid.length;
      const uniqueById = new Map<string, RecognizedComponent>();
      for (const item of valid) {
        if (!uniqueById.has(item.id)) uniqueById.set(item.id, item);
      }
      const depthOf = (id: string) => {
        let d = 0;
        let cur = parentOf.get(id);
        while (cur) {
          d++;
          cur = parentOf.get(cur);
        }
        return d;
      };
      const candidates = [...uniqueById.values()].sort((a, b) => depthOf(b.id) - depthOf(a.id));
      const keptIds = new Set<string>();
      const kept: RecognizedComponent[] = [];
      let droppedOverlapCount = 0;
      for (const item of candidates) {
        const hasKeptDescendant = [...keptIds].some((k) => {
          let cur = parentOf.get(k);
          while (cur) {
            if (cur === item.id) return true;
            cur = parentOf.get(cur);
          }
          return false;
        });
        if (hasKeptDescendant || hasAncestorIn(item.id, keptIds)) {
          droppedOverlapCount++;
          continue;
        }
        keptIds.add(item.id);
        kept.push(item);
      }
      const sorted = kept.sort((a, b) => (layerOrder.get(a.id) ?? 0) - (layerOrder.get(b.id) ?? 0));
      return { sorted, droppedRootOrMissingCount, droppedOverlapCount };
    };

    const buildGuardrailReport = (
      rawCount: number,
      kept: RecognizedComponent[],
      droppedRootOrMissingCount: number,
      droppedOverlapCount: number,
      invalidCatalogFallbackCount: number,
      droppedHallucinatedPropsCount: number,
      droppedHallucinatedModsCount = 0,
    ): Agent1GuardrailReport => {
      const groupCounts = new Map<string, number>();
      for (const c of kept) {
        const g = c.reusableGroup || c.componentName;
        groupCounts.set(g, (groupCounts.get(g) ?? 0) + 1);
      }
      const reusableGroupCount = [...groupCounts.values()].filter((n) => n > 1).length;
      return {
        rawCount,
        keptCount: kept.length,
        droppedRootOrMissingCount,
        droppedOverlapCount,
        invalidCatalogFallbackCount,
        droppedHallucinatedPropsCount,
        droppedHallucinatedModsCount,
        matchedLibraryCount: kept.filter((c) => c.status === 'reuse_direct').length,
        modifyExistingCount: kept.filter((c) => c.status === 'modify_existing').length,
        reusableGroupCount,
        newComponentCount: kept.filter((c) => c.status === 'new_component').length,
        staticLayoutCount: kept.filter((c) => c.status === 'static_layout').length,
        durationMs: Date.now() - startedAt,
      };
    };

    const key = process.env.LLM_API_KEY;
    if (!key) {
      const rootLayer = byId.get(frame.root);
      const candidates: DesignLayer[] = [];
      for (const cid of rootLayer?.children ?? []) {
        const child = byId.get(cid);
        if (!child) continue;
        if (
          child.kind === 'stack' &&
          child.children.length >= 3 &&
          /content|body|main|scroll/i.test(child.name)
        ) {
          for (const gcid of child.children) {
            const g = byId.get(gcid);
            if (g) candidates.push(g);
          }
        } else {
          candidates.push(child);
        }
      }
      const components: RecognizedComponent[] = candidates.map((layer) => {
        const texts = collectTexts(layer.id, 6);
        const pascal =
          layer.name
            .replace(/[^a-zA-Z0-9]+/g, ' ')
            .trim()
            .split(/\s+/)
            .filter(Boolean)
            .map((w) => w[0]!.toUpperCase() + w.slice(1))
            .join('') || 'DesignBlock';
        const isBanner = /banner|hero/i.test(layer.name);
        const isCountdown = /countdown|timer|倒计时/i.test(layer.name);
        const isTabs = /tab|分类|categor/i.test(layer.name);
        const matchedMaterialType = isCountdown
          ? 'Countdown'
          : isBanner
            ? 'Banner'
            : isTabs
              ? 'TabsContainer'
              : undefined;
        const extraTag =
          isCountdown && texts.length >= 3
            ? texts.find((t) => t.length <= 10 && !/\d{1,2}:\d{2}/.test(t) && t !== texts[0])
            : undefined;
        const modifications = extraTag
          ? [
              {
                id: `mod_${layer.id}_badge`,
                kind: 'add_prop' as const,
                targetProp: 'badgeText',
                label: '角标文案',
                propType: 'text' as const,
                sample: extraTag,
                description: `老组件 Countdown 缺少角标字段，新增可选 badgeText 展示「${extraTag}」`,
                breaking: false,
              },
            ]
          : [];
        return {
          id: layer.id,
          canvasNodeId: canvasIdFor(layer.id),
          componentName: pascal,
          title: layer.name,
          category: /nav|tab|bar/i.test(layer.name)
            ? 'navigation'
            : /search|filter|categor|button|countdown/i.test(layer.name)
              ? 'interactive'
              : /card|stay|product|list|item/i.test(layer.name)
                ? 'business'
                : 'layout',
          status: matchedMaterialType
            ? modifications.length > 0
              ? 'modify_existing'
              : 'reuse_direct'
            : /status/i.test(layer.name)
              ? 'static_layout'
              : 'new_component',
          matchedMaterialType,
          reason: matchedMaterialType
            ? modifications.length > 0
              ? `离线规则命中已有组件 ${matchedMaterialType}，检测到额外角标文案需增量扩展。`
              : `离线规则命中已有组件库 ${matchedMaterialType}（配置 LLM_API_KEY 后启用大模型语义拆解）。`
            : '未配置 LLM_API_KEY，按图层结构自动划分出的区块组件。',
          interaction: '',
          props: texts.slice(0, 4).map((sample, idx) => ({
            key: `text${idx + 1}`,
            label: `文案 ${idx + 1}`,
            type: 'text',
            sample,
          })),
          modifications,
        };
      });
      const { sorted, droppedRootOrMissingCount, droppedOverlapCount } = dedupeComponents(components);
      return designAnalysisSchema.parse({
        summary: `离线规则识别出 ${sorted.length} 个组件区块（配置 LLM_API_KEY 后可启用大模型语义拆解）。`,
        source: 'heuristic',
        components: sorted,
        guardrails: buildGuardrailReport(
          components.length,
          sorted,
          droppedRootOrMissingCount,
          droppedOverlapCount,
          0,
          0,
          0,
        ),
      });
    }

    const catalog = materialRegistry
      .exportCatalogForAgent()
      .filter((c) => !c.type.startsWith('Design') && c.type !== 'PageRoot');
    const queryText = [
      prdContext ?? '',
      ...frame.layers.slice(0, 60).map((l) => `${l.name} ${l.text?.text ?? ''}`),
    ]
      .join(' ')
      .slice(0, 1500);
    const publishedContracts = await this.getPublishedContractsForCatalog(queryText);

    const existingFieldKeysByType = new Map<string, Set<string>>();
    for (const c of catalog) {
      existingFieldKeysByType.set(c.type, new Set(c.propsFields.map((f) => f.key)));
    }
    for (const c of publishedContracts) {
      existingFieldKeysByType.set(
        `design.${c.key}@${c.version}`,
        new Set(c.fields.map((f) => f.key)),
      );
    }

    const systemPrompt = [
      '你是一名资深前端架构师（Agent 1：Figma 页面结构拆解、组件库 Diff 与复用评估 Agent），正在把一张 Figma 设计稿的图层树拆解为“互不重叠、边界清晰、可复用”的页面评估清单，供开发审核后派发给 Agent 2（编码 Agent）。',
      '请严格遵守以下规则：',
      '1. 只选择组件级容器节点（典型移动页面 4~12 个组件），例如：顶部状态栏、定位欢迎头、搜索筛选栏、分类标签栏、主推卡片、同构列表卡片、倒计时条、底部导航栏等。不要选根节点，不要选“Screen content”这种整页滚动大容器，也不要拆碎到单个文字或小图标。',
      '2. 严禁同时选中父节点和它的子节点，所有识别出的组件必须互斥不重叠。',
      '3. 对照 catalog（含 propsFields 字段清单）和 publishedDesignContracts（含 fields 字段清单），以及可选的 prdContext（活动玩法补充说明），严格按四态分类：',
      '   (a) "reuse_direct"（直接复用，0开发）：老组件核心用途一致且现有字段能完全满足设计稿（和 prdContext），填写 matchedMaterialType，并在 propBindings 中给出映射到老组件真实字段名的预填值；',
      '   (b) "modify_existing"（复用但需增量改造）：老组件核心用途一致，但设计稿多出 1~3 个老组件缺少的字段、样式变体或 prdContext 要求的交互变化；必须填写 matchedMaterialType，并在 modifications 数组中逐条列出原子修改项（不要重复提出老组件已有的字段，优先非破坏性新增 breaking: false）；',
      '   (c) "new_component"（需新开发）：组件库无合适底座；若页面存在多个结构相似的兄弟卡片，必须分别列出并赋予完全相同的 componentName 和 reusableGroup；',
      '   (d) "static_layout"（静态布局）：系统状态栏、纯分割标题等无交互静态块。',
      '4. 为每个组件提炼真实可配置的 props（key 用英文小驼峰，label 用中文，helpText 用一句运营能看懂的大白话说明该属性展示在哪/怎么配，type 选 text/image/color/number/boolean/list，sample 必须取自设计稿里的真实文案，严禁凭空捏造）。',
      '5. 只返回合法 JSON 对象：{"summary":"一句话总结页面结构、直接复用、需改造老组件与需新开发项","components":[{"id":"图层id","componentName":"PascalCase英文名","title":"中文业务组件名","category":"navigation|interactive|business|layout","status":"reuse_direct|modify_existing|new_component|static_layout","matchedMaterialType":"可选","reusableGroup":"可选，同页复用组件填相同组名","reason":"一句话说明划分与复用/改造判定理由","interaction":"交互行为说明","propBindings":{"已有字段key":"原稿提取值"},"modifications":[{"id":"mod_1","kind":"add_prop|update_style|add_variant|add_interaction","targetProp":"可选字段key","label":"可选中文名","propType":"text|image|color|number|boolean|list","sample":"可选原稿示例文案","description":"一句话修改说明","breaking":false}],"props":[{"key":"title","label":"标题","helpText":"面向运营的一句话配置说明","type":"text","sample":"原稿文案"}]}]}。',
    ].join('\n');

    const userPayload: Record<string, unknown> = {
      catalog: catalog.map((c) => ({
        type: c.type,
        title: c.title,
        aiHint: c.aiHint,
        propsFields: c.propsFields.map((f) => ({
          key: f.key,
          kind: f.kind,
          required: f.required,
          description: f.description,
        })),
      })),
      publishedDesignContracts: publishedContracts.map((c) => ({
        type: `design.${c.key}@${c.version}`,
        key: c.key,
        title: c.title,
        purpose: c.purpose,
        fields: c.fields.map((f) => ({
          key: f.key,
          label: f.label,
          type: f.type ?? 'text',
          ...(f.helpText ? { helpText: f.helpText } : {}),
        })),
      })),
      ...(prdContext ? { prdContext } : {}),
      designTree: buildOutline(frame.root, 0),
    };

    let res: Response;
    try {
      res = await fetch(
        (process.env.LLM_BASE_URL || 'https://api.deepseek.com/v1').replace(/\/$/, '') +
          '/chat/completions',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
          signal: AbortSignal.timeout(60000),
          body: JSON.stringify({
            model: process.env.LLM_MODEL || 'deepseek-chat',
            temperature: 0.2,
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: JSON.stringify(userPayload) },
            ],
          }),
        },
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new BadGatewayException(`连接模型服务失败（${msg}），请稍后重试。`);
    }
    if (!res.ok) throw new BadGatewayException('Agent 1 组件识别失败（HTTP ' + res.status + '）');
    const out = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const rawJson = JSON.parse(out.choices?.[0]?.message?.content || '{}');
    const propTypeEnum = z.enum(['text', 'image', 'color', 'number', 'boolean', 'list']);
    const llmSchema = z.object({
      summary: z
        .string()
        .nullish()
        .transform((v) => v || '已完成页面组件边界分割与复用评估'),
      components: z
        .array(
          z.object({
            id: z.string().min(1),
            componentName: z.string().min(1),
            title: z.string().min(1),
            category: z
              .enum(['navigation', 'interactive', 'business', 'layout'])
              .catch('business'),
            status: z
              .enum(['reuse_direct', 'modify_existing', 'new_component', 'static_layout', 'matched'])
              .transform((v) => (v === 'matched' ? 'reuse_direct' : v))
              .catch('new_component'),
            matchedMaterialType: z
              .string()
              .nullish()
              .transform((v) => v || undefined),
            reusableGroup: z
              .string()
              .nullish()
              .transform((v) => v || undefined),
            reason: z
              .string()
              .nullish()
              .transform((v) => v || ''),
            interaction: z
              .string()
              .nullish()
              .transform((v) => v || ''),
            propBindings: z
              .record(z.unknown())
              .nullish()
              .transform((v) => v ?? undefined),
            modifications: z
              .array(
                z.object({
                  id: z
                    .string()
                    .nullish()
                    .transform((v) => v || ''),
                  kind: z
                    .enum(['add_prop', 'update_style', 'add_variant', 'add_interaction'])
                    .catch('add_prop'),
                  targetProp: z
                    .string()
                    .nullish()
                    .transform((v) => v || undefined),
                  label: z
                    .string()
                    .nullish()
                    .transform((v) => v || undefined),
                  propType: propTypeEnum.nullish().transform((v) => v ?? undefined),
                  sample: z
                    .unknown()
                    .optional()
                    .transform((v) =>
                      Array.isArray(v)
                        ? v.map((x) => String(x)).join(', ')
                        : v === null || v === undefined
                          ? undefined
                          : String(v),
                    ),
                  description: z
                    .string()
                    .nullish()
                    .transform((v) => v || ''),
                  breaking: z
                    .boolean()
                    .nullish()
                    .transform((v) => Boolean(v)),
                }),
              )
              .nullish()
              .transform((v) => v ?? []),
            props: z
              .array(
                z.object({
                  key: z.string().min(1),
                  label: z.string().min(1),
                  helpText: z
                    .string()
                    .nullish()
                    .transform((v) => v || undefined),
                  required: z
                    .boolean()
                    .nullish()
                    .transform((v) => (typeof v === 'boolean' ? v : undefined)),
                  type: propTypeEnum.catch('text'),
                  sample: z
                    .unknown()
                    .optional()
                    .transform((v) =>
                      Array.isArray(v)
                        ? v.map((item) => String(item)).join(', ')
                        : v === null || v === undefined
                          ? ''
                          : String(v),
                    ),
                }),
              )
              .nullish()
              .transform((v) => v ?? []),
          }),
        )
        .default([]),
    });
    const llmOut = llmSchema.parse(rawJson);
    const catalogTypes = new Set(existingFieldKeysByType.keys());

    let invalidCatalogFallbackCount = 0;
    let droppedHallucinatedPropsCount = 0;
    let droppedHallucinatedModsCount = 0;

    const normalized: RecognizedComponent[] = llmOut.components.map((item) => {
      const wantsLibraryMatch =
        item.status === 'reuse_direct' || item.status === 'modify_existing';
      const validMatch =
        wantsLibraryMatch &&
        Boolean(item.matchedMaterialType) &&
        catalogTypes.has(item.matchedMaterialType!);
      if (wantsLibraryMatch && !validMatch) {
        invalidCatalogFallbackCount++;
      }

      const subtreeTexts = collectTexts(item.id, 20);
      const subtreeJoined = subtreeTexts.join('\n').toLowerCase();

      // 护栏 1：Props 示例文案 grounded 校验
      const groundedProps = item.props.filter((p) => {
        if (p.type === 'boolean' || p.type === 'image') return true;
        if (!p.sample.trim()) return true;
        const ok = isTextGrounded(p.sample, subtreeJoined);
        if (!ok) droppedHallucinatedPropsCount++;
        return ok;
      });

      // 护栏 2：修改清单三道确定性校验（白名单依赖、去重老组件已有字段、add_prop sample grounded 校验）
      const existingKeys = validMatch
        ? existingFieldKeysByType.get(item.matchedMaterialType!)
        : undefined;
      const filteredMods =
        validMatch && item.status === 'modify_existing'
          ? item.modifications
              .map((m, idx) => ({
                ...m,
                id: m.id || `mod_${item.id}_${idx + 1}`,
              }))
              .filter((m) => {
                if (!m.description.trim()) return false;
                if (m.kind === 'add_prop' && m.targetProp && existingKeys?.has(m.targetProp)) {
                  droppedHallucinatedModsCount++;
                  return false;
                }
                if (
                  m.kind === 'add_prop' &&
                  m.sample &&
                  m.propType !== 'boolean' &&
                  m.propType !== 'image' &&
                  !isTextGrounded(m.sample, subtreeJoined)
                ) {
                  droppedHallucinatedModsCount++;
                  return false;
                }
                return true;
              })
          : [];

      // 护栏 3：modify_existing 若经校验后无任何有效修改项，自动收敛为 reuse_direct
      let finalStatus: RecognizedComponent['status'] = validMatch
        ? item.status
        : wantsLibraryMatch
          ? 'new_component'
          : item.status;
      if (finalStatus === 'modify_existing' && filteredMods.length === 0) {
        finalStatus = 'reuse_direct';
      }

      return {
        ...item,
        props: groundedProps,
        modifications: finalStatus === 'modify_existing' ? filteredMods : [],
        propBindings: finalStatus === 'reuse_direct' ? item.propBindings : undefined,
        canvasNodeId: canvasIdFor(item.id),
        status: finalStatus,
        matchedMaterialType: validMatch ? item.matchedMaterialType : undefined,
      };
    });

    const { sorted, droppedRootOrMissingCount, droppedOverlapCount } = dedupeComponents(normalized);

    return designAnalysisSchema.parse({
      summary: llmOut.summary,
      source: 'agent',
      components: sorted,
      guardrails: buildGuardrailReport(
        llmOut.components.length,
        sorted,
        droppedRootOrMissingCount,
        droppedOverlapCount,
        invalidCatalogFallbackCount,
        droppedHallucinatedPropsCount,
        droppedHallucinatedModsCount,
      ),
    });
  }

  /**
   * Agent 2：根据 Agent 1 划分的组件边界 + Props 契约生成 TSX 代码与远程 ESM 产物
   * - 当 EXECUTION_MODE=queue 或 body.async=true 时走异步队列模式（返回 { accepted: true, jobId }）
   * - 默认本地开发保持同步返回，兼容现有调用方与单测
   */
  @Post('generate')
  @HttpCode(200)
  async generate(
    @Body()
    body: {
      task?: unknown;
      key?: string;
      version?: number;
      template?: string;
      async?: boolean;
    },
    @Req() req?: AuthenticatedRequest,
  ) {
    const taskParsed = componentTaskSchema.safeParse(body?.task ?? body);
    if (!taskParsed.success) {
      throw new BadRequestException({
        message: '组件边界任务格式无效',
        issues: taskParsed.error.issues,
      });
    }
    const actor = req?.user?.sub ?? 'local-user';
    if ((body?.async || process.env.EXECUTION_MODE === 'queue') && this.jobDispatcher) {
      const job = await this.jobDispatcher.enqueueGenerate(taskParsed.data, actor, {
        template: body?.template,
      });
      return {
        accepted: true,
        jobId: job.id,
        status: job.status,
        eventsUrl: `/api/design/jobs/${job.id}/events`,
      };
    }

    const agent = this.codingAgent ?? new CodingAgentService();
    try {
      return await agent.generate(taskParsed.data, {
        key: body?.key,
        version: body?.version,
        template: body?.template,
        actor,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('LLM_API_KEY')) {
        throw new ServiceUnavailableException(msg);
      }
      throw new BadGatewayException(msg);
    }
  }

  /**
   * Agent 2：冻结草稿并发布到正式可复用组件库（仅研发/管理员角色可操作），同步写入远程 CDN 与评测记录
   */
  @Roles('developer', 'admin')
  @Post('publish')
  async publish(
    @Body()
    body: {
      key?: string;
      target?: string;
      draftVersionId?: string;
      editedSource?: string;
      async?: boolean;
    },
    @Req() req?: AuthenticatedRequest,
  ) {
    const target = body?.target || body?.key || body?.draftVersionId;
    if (!target || typeof target !== 'string') {
      throw new BadRequestException('请提供待冻结发布的组件 key、路径或 draftVersionId');
    }
    const actor = req?.user?.sub ?? 'local-user';
    if ((body?.async || process.env.EXECUTION_MODE === 'queue') && this.jobDispatcher) {
      const job = await this.jobDispatcher.enqueuePublish(
        {
          target: body?.target || body?.key,
          draftVersionId: body?.draftVersionId,
          editedSource: body?.editedSource,
        },
        actor,
      );
      return {
        accepted: true,
        jobId: job.id,
        status: job.status,
        eventsUrl: `/api/design/jobs/${job.id}/events`,
      };
    }

    const agent = this.codingAgent ?? new CodingAgentService();
    try {
      const res = await agent.publish(target, {
        draftVersionId: body?.draftVersionId,
        editedSource: body?.editedSource,
        actor,
      });
      if (this.evalsService) {
        this.evalsService.createRun({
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
        });
      }
      return res;
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }
}

@Module({
  controllers: [DesignController],
  providers: [AssetStorageService, CodingAgentService],
})
export class DesignModule {}
