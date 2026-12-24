import type { DeployFailedComponent } from "../shared/deploy";
import { redactSecrets } from "./redact-secrets";
import type { DeployMetadataApi } from "./salesforce-ports";

const DEFAULT_DEPLOY_TIMEOUT_MS = 20 * 60 * 1000;
const MAX_STATUS_CHECK_RETRIES = 3;

export async function runMetadataDeploy(options: {
  metadata: DeployMetadataApi;
  zipBuffer: Buffer;
  checkOnly?: boolean;
  sleep: (milliseconds: number) => Promise<void>;
  pollIntervalMs: number;
  timeoutMs?: number;
  onProgress?: (progress: ReturnType<typeof readProgress>) => void;
  onJobId?: (jobId: string) => void;
}) {
  const { metadata, zipBuffer, sleep, pollIntervalMs } = options;
  const timeoutMs = options.timeoutMs ?? DEFAULT_DEPLOY_TIMEOUT_MS;
  const signal = AbortSignal.timeout(timeoutMs);
  const deadline = Date.now() + timeoutMs;
  let jobId: string | undefined;
  const timeoutError = () =>
    new Error(
      `Metadata API deploy timed out after ${timeoutMs}ms${jobId ? ` (job ${jobId})` : ""}.`,
    );
  const timeout = Promise.withResolvers<never>();
  const onTimeout = () => timeout.reject(timeoutError());
  signal.addEventListener("abort", onTimeout, { once: true });
  const wait = <T>(promise: PromiseLike<T>) => Promise.race([promise, timeout.promise]);

  try {
    const startResponse = await wait(
      metadata.deploy(zipBuffer, {
        ...(options.checkOnly === undefined ? {} : { checkOnly: options.checkOnly }),
        rollbackOnError: true,
        singlePackage: true,
      }),
    );
    const startPayload = await wait(readDeployStartPayload(startResponse));
    jobId = readJobId(startPayload) ?? readJobId(startResponse);
    if (!jobId) {
      throw new Error(
        `Salesforce did not return a deploy job id. ${summarizeResultShape(startPayload ?? startResponse)}`,
      );
    }
    options.onJobId?.(jobId);

    // The job exists from here on: losing track of it is not the same as it failing.
    const unknownOutcome = (reason: string) => ({
      payload: { id: jobId } as Record<string, unknown>,
      state: "Unknown",
      message: `Deploy status is unknown: ${reason} (job ${jobId}). The deploy may still be running or may have completed. Check Deployment Status in the org before retrying.`,
    });
    const timedOut = () => unknownOutcome(`timed out after ${timeoutMs}ms`);
    let statusFailures = 0;

    for (;;) {
      if (Date.now() >= deadline) return timedOut();
      let payload: Record<string, unknown>;
      try {
        await wait(sleep(pollIntervalMs * 2 ** Math.max(0, statusFailures - 1)));
        payload = unwrapDeployResult(await wait(metadata.checkDeployStatus(jobId, true)));
      } catch (error) {
        if (signal.aborted) return timedOut();
        statusFailures += 1;
        if (statusFailures <= MAX_STATUS_CHECK_RETRIES) continue;
        const detail = error instanceof Error ? redactSecrets(error.message) : "Unknown error.";
        return unknownOutcome(
          `status checks failed ${statusFailures} times, last error: ${detail}`,
        );
      }
      statusFailures = 0;
      const progress = readProgress(payload);
      options.onProgress?.(progress);
      if (progress.isTerminal) return { payload, state: progress.state, message: undefined };
    }
  } finally {
    signal.removeEventListener("abort", onTimeout);
  }
}

function toObject(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function unwrapDeployResult(value: unknown): Record<string, unknown> {
  const objectValue = toObject(value);
  if (!objectValue) return {};
  const nestedResult = toObject(objectValue.result);
  return nestedResult ?? objectValue;
}

async function readDeployStartPayload(value: unknown) {
  const record = toObject(value);
  if (!record) return undefined;
  const checkCandidate = record.check;
  if (typeof checkCandidate === "function") {
    const checkResult = await (checkCandidate as () => Promise<unknown>).call(value);
    return unwrapDeployResult(checkResult);
  }
  return unwrapDeployResult(record);
}

function readJobId(result: unknown, seen = new Set<object>()): string | undefined {
  const record = toObject(result);
  if (!record || seen.has(record)) return undefined;
  seen.add(record);
  const directCandidates = [record.id, record.jobId, record.asyncId, record.deployId];
  for (const candidate of directCandidates) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  for (const [key, fieldValue] of Object.entries(record)) {
    if (
      typeof fieldValue === "string" &&
      (key.toLowerCase().includes("id") || key.toLowerCase().includes("job")) &&
      fieldValue.trim()
    ) {
      return fieldValue.trim();
    }
  }
  for (const nestedValue of Object.values(record)) {
    if (Array.isArray(nestedValue)) {
      for (const nestedItem of nestedValue) {
        const found = readJobId(nestedItem, seen);
        if (found) return found;
      }
      continue;
    }
    const found = readJobId(nestedValue, seen);
    if (found) return found;
  }
  return undefined;
}

/** One status read of an existing deploy job. */
export async function readDeployJob(metadata: DeployMetadataApi, jobId: string) {
  const raw = (await metadata.checkDeployStatus(jobId, true)) as Record<string, unknown>;
  const { state, message, isTerminal } = readProgress(raw);
  const problems = readComponentFailures(raw).flatMap((failure) =>
    typeof failure.problem === "string" ? [failure.problem] : [],
  );
  return {
    state,
    done: isTerminal,
    success: state === "Succeeded",
    message: problems.length ? `${message}: ${problems.join("; ")}` : message,
  };
}

function readProgress(rawResult: Record<string, unknown>) {
  const state = readStatusString(rawResult);
  const total = readNumberField(rawResult, "numberComponentsTotal");
  const deployed = readNumberField(rawResult, "numberComponentsDeployed");
  const errors = readNumberField(rawResult, "numberComponentErrors");
  const processed = Math.max(0, deployed + errors);
  const isTerminal = isTerminalState(state);
  const percentComplete = isTerminal
    ? 100
    : total > 0
      ? Math.min(99, Math.round((processed / total) * 100))
      : 0;
  return {
    state,
    processed,
    total,
    percentComplete,
    isTerminal,
    message: `${state} ${percentComplete}% (${processed}/${total || 0} components processed)`,
  };
}

function readStatusString(rawResult: Record<string, unknown>) {
  const status = rawResult.status;
  return typeof status === "string" && status.trim() ? status.trim() : "InProgress";
}

function readNumberField(rawResult: Record<string, unknown>, field: string) {
  const value = rawResult[field];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function isTerminalState(state: string) {
  return (
    state === "Succeeded" ||
    state === "SucceededPartial" ||
    state === "Failed" ||
    state === "Canceled" ||
    state === "FinalizingDeployFailed"
  );
}

export function readComponentFailures(rawResult: Record<string, unknown>) {
  const failures = toObject(rawResult.details)?.componentFailures;
  return (Array.isArray(failures) ? failures : [failures])
    .map(toObject)
    .filter((failure) => failure !== undefined);
}

export function extractFailedComponents(
  rawResult: Record<string, unknown>,
): DeployFailedComponent[] {
  return readComponentFailures(rawResult).flatMap((failure) => {
    const metadataType = stringOrEmpty(failure.componentType);
    const fullName = stringOrEmpty(failure.fullName);
    const problem = stringOrEmpty(failure.problem) || "Deploy failure.";
    return metadataType && fullName ? [{ metadataType, fullName, problem }] : [];
  });
}

function stringOrEmpty(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function summarizeResultShape(result: unknown) {
  const record = toObject(result);
  if (!record) return "Start result payload was empty.";
  const keys = Object.keys(record);
  if (!keys.length) return "Start result payload had no keys.";
  return `Start result keys: ${keys.join(", ")}.`;
}
