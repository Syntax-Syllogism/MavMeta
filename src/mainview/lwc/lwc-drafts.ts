import { computeDirtyFiles, type LwcEditorFile } from "./lwc-view-model";
import type { LwcBundleSummary, LwcFile } from "../../shared/lwc";

/** Unsaved edits to one bundle, kept outside the component so tool and org switches keep them. */
export type LwcDraft = {
  bundle: LwcBundleSummary;
  files: LwcEditorFile[];
  lastModifiedDate: string | undefined;
  sources: Map<string, string>;
};

export const lwcDrafts = new Map<string, LwcDraft>();

export function lwcDraftKey(username: string, bundleId: string): string {
  return `${username}::${bundleId}`;
}

/** The dirty-bundle switch confirm keeps at most one draft per org. */
export function findLwcDraft(username: string): LwcDraft | undefined {
  for (const [key, draft] of lwcDrafts) {
    if (key.startsWith(`${username}::`)) return draft;
  }
  return undefined;
}

/** Drops a draft that holds no edits against its baseline. */
export function deleteCleanDraft(key: string) {
  const draft = lwcDrafts.get(key);
  if (draft && computeDirtyFiles(draft.files, draft.sources).length === 0) lwcDrafts.delete(key);
}

/** Advances the baseline to what was saved. Edits made meanwhile stay dirty. */
export function withSavedSources(
  files: LwcEditorFile[],
  saved: Array<{ path: string; source: string }>,
  lastModifiedDate: string,
): LwcEditorFile[] {
  const deployed = new Map(saved.map((file) => [file.path, file.source]));
  return files.map((file) => {
    const source = deployed.get(file.filePath);
    if (source === undefined) return { ...file, lastModifiedDate };
    return { ...file, source, lastModifiedDate, removedFromOrg: false };
  });
}

export function markDraftSaved(
  orgUsername: string,
  bundleId: string,
  saved: Array<{ path: string; source: string }>,
  lastModifiedDate: string,
) {
  const key = lwcDraftKey(orgUsername, bundleId);
  const draft = lwcDrafts.get(key);
  if (!draft) return;
  const files = withSavedSources(draft.files, saved, lastModifiedDate);
  lwcDrafts.set(key, { ...draft, files, lastModifiedDate });
  deleteCleanDraft(key);
}

/**
 * Moves a draft onto the bundle now in the org, after a save with an unknown
 * outcome succeeded. The org's files become the baseline, and files the user
 * never touched follow them. Where the org holds something unexpected under an
 * edit, the edit and the old timestamp stay, so the next save reports a conflict.
 * An edit to a file the org removed stays unsaved even if it matches the old source.
 */
export function rebaseDraft(
  draft: LwcDraft,
  sent: Array<{ path: string; source: string }>,
  current: { bundle: LwcBundleSummary; files: LwcFile[] },
): { draft: LwcDraft; conflicts: string[] } {
  const sentSources = new Map(sent.map((file) => [file.path, file.source]));
  const oldSources = new Map(draft.files.map((file) => [file.filePath, file.source]));
  const isTouched = (path: string) =>
    sentSources.has(path) || draft.sources.get(path) !== oldSources.get(path);
  const files: LwcEditorFile[] = [...current.files];
  const sources = new Map<string, string>();
  const conflicts: string[] = [];

  for (const { filePath, source } of current.files) {
    const local = draft.sources.get(filePath);
    if (local === undefined || !isTouched(filePath)) {
      sources.set(filePath, source);
      continue;
    }
    sources.set(filePath, local);
    const expected = sentSources.get(filePath) ?? oldSources.get(filePath);
    if (source !== expected && source !== local) conflicts.push(filePath);
  }

  // Edits to files that are gone from the org.
  for (const file of draft.files) {
    const local = draft.sources.get(file.filePath);
    if (sources.has(file.filePath) || local === undefined || !isTouched(file.filePath)) continue;
    files.push({ ...file, removedFromOrg: true });
    sources.set(file.filePath, local);
    conflicts.push(file.filePath);
  }

  const lastModifiedDate = conflicts.length
    ? draft.lastModifiedDate
    : current.bundle.lastModifiedDate;
  return { draft: { bundle: current.bundle, files, lastModifiedDate, sources }, conflicts };
}
