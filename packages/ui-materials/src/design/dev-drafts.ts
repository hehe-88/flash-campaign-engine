import type { DesignRelease } from './renderers.js';

export type DraftModule = { default?: DesignRelease };

interface ViteGlobHost {
  glob<T = unknown>(pattern: string, options: { eager: true }): Record<string, T>;
}

export const draftModules: Record<string, DraftModule> = (
  import.meta as unknown as ViteGlobHost
).glob<DraftModule>('./drafts/*.tsx', { eager: true });
