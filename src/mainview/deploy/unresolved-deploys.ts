/**
 * Deploy jobs whose outcome is unknown. Salesforce may still be applying them, so
 * their identity is kept apart from the cart and editor workflows, and persisted,
 * until the user has seen a final state.
 */
import { get, writable } from "svelte/store";
import { backendClient } from "../backend/backend-client";

export type UnresolvedDeploy = {
  jobId: string;
  /** The org the job runs in, which may no longer be the active org. */
  orgUsername: string;
  label: string;
  message: string;
  /** Set for LWC saves, which stay blocked until the job is resolved. */
  bundleId?: string;
  /** Set once Salesforce reports a final state. */
  resolved?: boolean;
  /** The last status read failed, so the entry may be dismissed by hand. */
  checkFailed?: boolean;
};

type ResolvedListener = (deploy: UnresolvedDeploy, success: boolean) => void;

const STORAGE_KEY = "mavmeta.unresolvedDeploys";
const resolvedListeners = new Set<ResolvedListener>();
const checkSequences = new Map<string, number>();

export const unresolvedDeploys = writable<UnresolvedDeploy[]>(readStored());

unresolvedDeploys.subscribe((entries) => {
  if (typeof localStorage === "undefined") return;
  if (entries.length) localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  else localStorage.removeItem(STORAGE_KEY);
});

function readStored(): UnresolvedDeploy[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is UnresolvedDeploy =>
        typeof entry?.jobId === "string" && typeof entry?.orgUsername === "string",
    );
  } catch {
    return [];
  }
}

export function trackUnresolvedDeploy(deploy: UnresolvedDeploy) {
  unresolvedDeploys.update((entries) => {
    if (entries.some((entry) => entry.jobId === deploy.jobId && entry.resolved)) return entries;
    return [...entries.filter((entry) => entry.jobId !== deploy.jobId), deploy];
  });
}

export function dismissUnresolvedDeploy(jobId: string) {
  unresolvedDeploys.update((entries) => entries.filter((entry) => entry.jobId !== jobId));
}

export function findBlockingDeploy(
  entries: UnresolvedDeploy[],
  orgUsername: string,
  bundleId: string,
) {
  return entries.find(
    (entry) => entry.orgUsername === orgUsername && entry.bundleId === bundleId && !entry.resolved,
  );
}

export function onDeployResolved(listener: ResolvedListener): () => void {
  resolvedListeners.add(listener);
  return () => void resolvedListeners.delete(listener);
}

function find(jobId: string) {
  return get(unresolvedDeploys).find((entry) => entry.jobId === jobId);
}

function applyStatus(jobId: string, status: { done: boolean; success: boolean; message: string }) {
  let resolved: UnresolvedDeploy | undefined;
  unresolvedDeploys.update((entries) =>
    entries.map((entry) => {
      if (entry.jobId !== jobId || entry.resolved) return entry;
      const next = {
        ...entry,
        message: status.message,
        resolved: status.done,
        checkFailed: false,
      };
      if (status.done) resolved = next;
      return next;
    }),
  );
  if (!resolved) return;
  for (const listener of resolvedListeners) listener(resolved, status.success);
}

export async function checkUnresolvedDeploy(jobId: string): Promise<void> {
  const deploy = find(jobId);
  if (!deploy || deploy.resolved) return;
  const sequence = (checkSequences.get(jobId) ?? 0) + 1;
  checkSequences.set(jobId, sequence);
  const isLatest = () => checkSequences.get(jobId) === sequence;
  try {
    const status = await backendClient.getDeployJobStatus({
      orgUsername: deploy.orgUsername,
      jobId,
    });
    const current = find(jobId);
    if (!current || current.resolved) return;
    if (!status.done && !isLatest()) return;
    applyStatus(jobId, status);
  } catch (error) {
    if (!isLatest()) return;
    unresolvedDeploys.update((entries) =>
      entries.map((entry) =>
        entry.jobId === jobId && !entry.resolved
          ? { ...entry, message: toMessage(error), checkFailed: true }
          : entry,
      ),
    );
  }
}

export async function cancelUnresolvedDeploy(jobId: string): Promise<string | undefined> {
  const deploy = find(jobId);
  if (!deploy || deploy.resolved) return undefined;
  let message: string;
  try {
    const response = await backendClient.cancelDeployJob({
      orgUsername: deploy.orgUsername,
      jobId,
    });
    message = response.message;
  } catch (error) {
    message = toMessage(error);
  }
  unresolvedDeploys.update((entries) =>
    entries.map((entry) =>
      entry.jobId === jobId && !entry.resolved ? { ...entry, message } : entry,
    ),
  );
  return message;
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Request failed.";
}
