/// <reference types="vite/client" />
import {
  clearDesignDrafts,
  installDesignDraft,
  registerMaterialRenderer,
  type DesignRelease,
} from '@flash/ui-materials';
import { draftModules, type DraftModule } from '@flash/ui-materials/dev-drafts';
import {
  publishDevDraftsSnapshot,
  type DevDraftFileError,
} from './dev-drafts-bus.js';

function loadAllDrafts(modules: Record<string, DraftModule>) {
  clearDesignDrafts();
  const pathsByKey = new Map<string, string>();
  const errors: DevDraftFileError[] = [];

  for (const [rawPath, mod] of Object.entries(modules)) {
    const fileLabel = rawPath.startsWith('./drafts/')
      ? 'packages/ui-materials/src/design/' + rawPath.slice(2)
      : rawPath.replace(/^(\.\.\/)+/, '');
    const release = mod?.default as DesignRelease | undefined;
    if (
      !release ||
      typeof release !== 'object' ||
      !('manifest' in release) ||
      typeof release.render !== 'function'
    ) {
      errors.push({ file: fileLabel, message: '草稿缺少 export default { manifest, render }' });
      continue;
    }
    try {
      installDesignDraft(release, registerMaterialRenderer);
      pathsByKey.set(release.manifest.key, fileLabel);
    } catch (err) {
      errors.push({
        file: fileLabel,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  publishDevDraftsSnapshot(pathsByKey, errors);
}

loadAllDrafts(draftModules);

if (import.meta.hot) {
  import.meta.hot.accept('@flash/ui-materials/dev-drafts', (nextMod) => {
    if (nextMod?.draftModules) {
      loadAllDrafts(nextMod.draftModules as Record<string, DraftModule>);
    }
  });
}
