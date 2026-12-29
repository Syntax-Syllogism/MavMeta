/**
 * LWC saves outlive the playground that started them. The request and the draft
 * reconciliation live here, so whichever instance is mounted sees the same state.
 */
import { get, writable } from "svelte/store";
import { backendClient } from "../backend/backend-client";
import { clearLwcCaches } from "../org-caches";
import { onDeployResolved, trackUnresolvedDeploy } from "../deploy/unresolved-deploys";
import type { DeployLwcBundleRequest, DeployLwcBundleResponse } from "../../shared/lwc";
import {
  deleteCleanDraft,
  lwcDraftKey,
  lwcDrafts,
  markDraftSaved,
  rebaseDraft,
  type LwcDraft,
} from "./lwc-drafts";

type LwcSave = {
  orgUsername: string;
  bundleId: string;
  bundleName: string;
  files: DeployLwcBundleRequest["files"];
  /** The baseline the save was made from. */
  expectedLastModifiedDate: string;
  /** The conflict check was skipped. */
  force: boolean;
};

/**
 * The timestamp a successful save leaves the editor on. A forced save keeps the
 * old one: files it did not send may be stale until the bundle is read again.
 */
export function savedBaseline(save: LwcSave, newLastModifiedDate: string): string {
  return save.force ? save.expectedLastModifiedDate : newLastModifiedDate;
}

/** A save with an unknown outcome was later confirmed, and the draft moved onto the org's bundle. */
type LwcReconciliation = {
  draft: LwcDraft;
  /** Files with local edits that the org changed too. */
  conflicts: string[];
};

export type LwcSaveEvent = LwcSave &
  (
    | { result: DeployLwcBundleResponse; error?: never; reconciled?: never }
    | { result?: never; error: string; reconciled?: never }
    | { result?: never; error?: never; reconciled: LwcReconciliation }
  );

/** Draft keys with a save in flight. */
export const pendingLwcSaves = writable<ReadonlySet<string>>(new Set());

const listeners = new Set<(event: LwcSaveEvent) => void>();
/** Saves whose outcome is still unknown, by job id. */
const unconfirmed = new Map<string, LwcSave>();

export function onLwcSaveSettled(listener: (event: LwcSaveEvent) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function isLwcSavePending(key: string): boolean {
  return get(pendingLwcSaves).has(key);
}

function setPending(key: string, pending: boolean) {
  pendingLwcSaves.update((current) => {
    const next = new Set(current);
    if (pending) next.add(key);
    else next.delete(key);
    return next;
  });
}

export async function saveLwcBundle(
  bundleName: string,
  request: DeployLwcBundleRequest,
  onSaved?: (orgUsername: string) => void,
): Promise<void> {
  const { orgUsername, bundleId, files } = request;
  const key = lwcDraftKey(orgUsername, bundleId);
  const { expectedLastModifiedDate } = request;
  const force = !!request.force;
  const save = { orgUsername, bundleId, bundleName, files, expectedLastModifiedDate, force };
  let event: LwcSaveEvent;
  setPending(key, true);
  try {
    event = { ...save, result: await backendClient.deployLwcBundle(request) };
  } catch (error) {
    event = { ...save, error: error instanceof Error ? error.message : "Request failed." };
  }

  const result = event.result;
  if (result?.status === "success") {
    markDraftSaved(orgUsername, bundleId, files, savedBaseline(save, result.newLastModifiedDate));
  } else if (result?.status === "unknown") {
    unconfirmed.set(result.jobId, save);
    trackUnresolvedDeploy({
      jobId: result.jobId,
      orgUsername,
      bundleId,
      label: `LWC save of ${bundleName}`,
      message: result.message,
    });
  } else {
    deleteCleanDraft(key);
  }
  setPending(key, false);

  // The org changed, or may still be changing.
  if (result?.status === "success" || result?.status === "unknown") {
    clearLwcCaches(orgUsername);
    onSaved?.(orgUsername);
  }
  for (const listener of listeners) listener(event);
}

onDeployResolved((deploy, success) => {
  const save = unconfirmed.get(deploy.jobId);
  unconfirmed.delete(deploy.jobId);
  if (!deploy.bundleId) return;
  const key = lwcDraftKey(deploy.orgUsername, deploy.bundleId);
  if (!success || !save) {
    deleteCleanDraft(key);
    return;
  }
  // The resolved job no longer blocks the bundle, so block it until the draft is current.
  setPending(key, true);
  void reconcile(key, save);
});

async function reconcile(key: string, save: LwcSave) {
  let current;
  try {
    current = await backendClient.getLwcBundle({
      orgUsername: save.orgUsername,
      bundleId: save.bundleId,
    });
  } catch {
    return; // The old baseline stays, so the next save reports a conflict.
  } finally {
    setPending(key, false);
  }
  clearLwcCaches(save.orgUsername);

  const draft = lwcDrafts.get(key);
  // Discarded, reloaded or saved since: that newer state is left alone.
  if (!draft || draft.lastModifiedDate !== save.expectedLastModifiedDate) return;
  const reconciled = rebaseDraft(draft, save.files, current);
  lwcDrafts.set(key, reconciled.draft);
  deleteCleanDraft(key);
  for (const listener of listeners) listener({ ...save, reconciled });
}
