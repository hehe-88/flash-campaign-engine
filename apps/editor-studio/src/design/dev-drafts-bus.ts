export interface DevDraftFileError {
  file: string;
  message: string;
}

const listeners = new Set<() => void>();
let revision = 0;
let fileErrors: DevDraftFileError[] = [];
let draftPaths = new Map<string, string>();

export function subscribeDevDrafts(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getDevDraftsRevision(): number {
  return revision;
}

export function getDevDraftErrors(): DevDraftFileError[] {
  return fileErrors;
}

export function getDevDraftFilePath(componentKey: string): string | undefined {
  return draftPaths.get(componentKey);
}

export function publishDevDraftsSnapshot(
  pathsByKey: Map<string, string>,
  errors: DevDraftFileError[],
): void {
  draftPaths = pathsByKey;
  fileErrors = errors;
  revision++;
  for (const listener of listeners) listener();
}
