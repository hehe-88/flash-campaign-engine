import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { designContractSchema, type DesignContract } from '@flash/schema-protocol';
import {
  extractComponentFunctionFromSource,
  runSandboxRequest,
} from '@flash/sandbox-runner';
import {
  LocalMaterialRegistryRepository,
  LocalObjectStorageAdapter,
  LocalPageRepository,
  PostgresMaterialRegistryRepository,
  PostgresPageRepository,
  PrismaSqlExecutor,
  S3ObjectStorageAdapter,
  type IMaterialRegistryRepository,
  type IObjectStorageService,
  type IPageRepository,
} from '@flash/core-server/ports';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

const EXT_TO_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
};

function replaceUrlsDeep<T>(value: T, replacements: Map<string, string>): T {
  if (replacements.size === 0) return value;
  const raw = JSON.stringify(value);
  let replaced = raw;
  for (const [oldUrl, newUrl] of replacements.entries()) {
    replaced = replaced.replaceAll(oldUrl, newUrl);
  }
  return JSON.parse(replaced) as T;
}

async function main() {
  const dryRun = process.argv.includes('--dry-run') || !process.argv.includes('--apply');
  const isCloud = process.env.STORAGE_MODE === 'cloud';

  console.log(
    `[migrate] 开始存量本地数据迁移 (mode=${dryRun ? 'DRY-RUN' : 'APPLY'}, target=${isCloud ? 'PostgreSQL+S3' : 'LocalPorts'})`,
  );

  const sql = isCloud && !dryRun ? new PrismaSqlExecutor() : undefined;
  const objectStorage: IObjectStorageService =
    isCloud && !dryRun ? new S3ObjectStorageAdapter() : new LocalObjectStorageAdapter();
  const materialRepo: IMaterialRegistryRepository =
    sql ? new PostgresMaterialRegistryRepository(sql) : new LocalMaterialRegistryRepository();
  const pageRepo: IPageRepository =
    sql ? new PostgresPageRepository(sql) : new LocalPageRepository();

  // 1. 迁移 storage/assets/* 图片切图
  const assetsDir = join(REPO_ROOT, 'storage/assets');
  const urlMap = new Map<string, string>();
  const oldApiBase = (
    process.env.LEGACY_API_BASE || `http://localhost:${process.env.CORE_SERVER_PORT || 4000}/api`
  ).replace(/\/$/, '');

  let assetCount = 0;
  if (existsSync(assetsDir)) {
    const files = readdirSync(assetsDir).filter((f) => !f.startsWith('.'));
    for (const file of files) {
      const mime = EXT_TO_MIME[extname(file).toLowerCase()];
      if (!mime) continue;
      assetCount++;
      const oldUrl = `${oldApiBase}/assets/${file}`;
      if (dryRun) {
        console.log(`  [asset] DRY-RUN upload assets/${file} (${mime})`);
        continue;
      }
      const buf = readFileSync(join(assetsDir, file));
      const uploaded = await objectStorage.putObject({
        key: `assets/${file}`,
        body: buf,
        contentType: mime,
        cacheControl: 'public, max-age=31536000, immutable',
      });
      urlMap.set(oldUrl, uploaded.cdnUrl);
    }
  }
  console.log(`[migrate] 图片资源扫描完成: ${assetCount} 个`);

  // 2. 迁移 packages/ui-materials/src/design/published/*_v*.tsx
  const publishedDir = join(REPO_ROOT, 'packages/ui-materials/src/design/published');
  let materialCount = 0;
  if (existsSync(publishedDir)) {
    const files = readdirSync(publishedDir).filter((f) => /_v\d+\.tsx$/.test(f));
    for (const file of files) {
      const fullPath = join(publishedDir, file);
      const source = readFileSync(fullPath, 'utf8');
      const mod = (await import(pathToFileURL(fullPath).href)) as {
        default?: { manifest?: unknown };
      };
      const contract: DesignContract = designContractSchema.parse(mod.default?.manifest);
      materialCount++;

      if (dryRun) {
        console.log(`  [material] DRY-RUN verify & bundle ${contract.key}@${contract.version} (${file})`);
        continue;
      }

      const componentFn = extractComponentFunctionFromSource(source);
      const sandboxRes = await runSandboxRequest({
        mode: 'verify_and_bundle',
        contract,
        componentCode: componentFn,
        fullSource: source,
      });
      if (!sandboxRes.ok || !sandboxRes.bundleCode || !sandboxRes.verification) {
        throw new Error(`迁移组件 ${file} 未通过沙箱校验: ${sandboxRes.error}`);
      }

      const uploaded = await objectStorage.putObject({
        key: `materials/published/${contract.key}/v${contract.version}.${sandboxRes.contentHash8}.mjs`,
        body: sandboxRes.bundleCode,
        contentType: 'application/javascript; charset=utf-8',
      });

      await materialRepo.promoteToPublished({
        componentKey: contract.key,
        expectedVersion: contract.version,
        manifest: contract,
        sourceCode: source,
        bundleUrl: uploaded.cdnUrl,
        bundleIntegrity: sandboxRes.bundleIntegrity!,
        verification: sandboxRes.verification,
        editDiffRatio: 0,
        publishedBy: 'migration-script',
      });
      console.log(`  [material] 已迁移 ${contract.key}@${contract.version} -> ${uploaded.cdnUrl}`);
    }
  }
  console.log(`[migrate] 已发布组件扫描完成: ${materialCount} 个`);

  // 3. 迁移 storage/data/pages.json
  const pagesFile = join(REPO_ROOT, 'storage/data/pages.json');
  let pageCount = 0;
  if (existsSync(pagesFile)) {
    const pages = JSON.parse(readFileSync(pagesFile, 'utf8')) as Array<{
      slug: string;
      title: string;
      draftSchema: unknown;
      designMeta?: unknown;
    }>;
    for (const p of pages) {
      pageCount++;
      if (dryRun) {
        console.log(`  [page] DRY-RUN migrate slug="${p.slug}" title="${p.title}"`);
        continue;
      }
      const rewrittenSchema = replaceUrlsDeep(p.draftSchema, urlMap);
      const rewrittenMeta = replaceUrlsDeep(p.designMeta ?? null, urlMap);
      const existing = await pageRepo.getBySlug(p.slug);
      if (existing) {
        await pageRepo.updatePageDraft(
          p.slug,
          { title: p.title, draftSchema: rewrittenSchema, designMeta: rewrittenMeta },
          'migration-script',
        );
      } else {
        await pageRepo.createPage({
          slug: p.slug,
          title: p.title,
          draftSchema: rewrittenSchema,
          designMeta: rewrittenMeta,
          actor: 'migration-script',
        });
      }
      console.log(`  [page] 已迁移页面 "${p.slug}"`);
    }
  }
  console.log(`[migrate] 页面会话扫描完成: ${pageCount} 个`);

  console.log(`[migrate] 完成！${dryRun ? '（当前为 DRY-RUN，未写入目标库；追加 --apply 执行真实迁移）' : ''}`);
}

main().catch((err) => {
  console.error('[migrate] 迁移失败:', err);
  process.exit(1);
});
