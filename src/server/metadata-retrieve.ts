/** Limits shared by every Metadata API retrieve: compare, source preview and cross-org deploy. */
import type { RetrieveMetadataApi } from "./salesforce-ports";

export const DEFAULT_RETRIEVE_POLL_TIMEOUT_MS = 120000;
export const DEFAULT_RETRIEVE_POLL_INTERVAL_MS = 2000;
export const MAX_CONCURRENT_RETRIEVES = 3;

/** Replaces the SDK's short default polling before a retrieve is started. */
export function configureRetrievePolling(connection: {
  metadata: Pick<RetrieveMetadataApi, "pollInterval" | "pollTimeout">;
}) {
  connection.metadata.pollTimeout = positiveNumber(
    process.env.MAVMETA_RETRIEVE_POLL_TIMEOUT_MS,
    DEFAULT_RETRIEVE_POLL_TIMEOUT_MS,
  );
  connection.metadata.pollInterval = positiveNumber(
    process.env.MAVMETA_RETRIEVE_POLL_INTERVAL_MS,
    DEFAULT_RETRIEVE_POLL_INTERVAL_MS,
  );
}

/** Returns a runner that keeps at most `maxConcurrent` tasks in flight, in call order. */
export function createLimiter(maxConcurrent: number) {
  let active = 0;
  const waiting: Array<() => void> = [];

  return async function limit<T>(task: () => Promise<T>): Promise<T> {
    if (active < maxConcurrent) active += 1;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await task();
    } finally {
      // Hand the slot straight to the next task so a new caller cannot overtake it.
      const next = waiting.shift();
      if (next) next();
      else active -= 1;
    }
  };
}

function positiveNumber(value: string | undefined, fallback: number) {
  const configured = Number(value);
  return Number.isFinite(configured) && configured > 0 ? configured : fallback;
}
