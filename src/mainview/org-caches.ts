import { lwcBundleListCache } from "./lwc/lwc-cache";
import { objectChildrenCache, objectListCache } from "./objects/object-explorer-cache";

/** Per-org counters so a response requested before an invalidation is never cached after it. */
const generations = new Map<string, number>();

export function orgCacheGeneration(username: string): number {
  return generations.get(username) ?? 0;
}

function bumpGeneration(username: string) {
  generations.set(username, orgCacheGeneration(username) + 1);
}

export function clearObjectCaches(username: string) {
  bumpGeneration(username);
  for (const cache of [objectListCache, objectChildrenCache]) {
    for (const key of cache.keys()) {
      if (key.startsWith(`${username}::`)) cache.delete(key);
    }
  }
}

export function clearLwcCaches(username: string) {
  bumpGeneration(username);
  lwcBundleListCache.delete(username);
}

type InvalidationListener = (username: string) => void;
const invalidationListeners = new Set<InvalidationListener>();

/** Lets a mounted view reload what it is showing. Returns the unsubscribe function. */
export function onOrgInvalidated(listener: InvalidationListener): () => void {
  invalidationListeners.add(listener);
  return () => void invalidationListeners.delete(listener);
}

/** Forgets every client-side cache for an org after it may have changed. Drafts are not caches. */
export function clearOrgCaches(username: string) {
  clearObjectCaches(username);
  clearLwcCaches(username);
  for (const listener of invalidationListeners) listener(username);
}
