import { randomUUID } from "node:crypto";
import path from "node:path";

import JSZip from "jszip";
import { configureRetrievePolling } from "./metadata-retrieve";
import { createSalesforceConnection } from "./salesforce-connection";

import type {
  CancelDeployResponse,
  CancelCrossOrgDeployResponse,
  CancelDeployJobResponse,
  CancelDestructiveDeployResponse,
  CrossOrgDeployResult,
  CrossOrgDeployStatusResponse,
  DeployFailedComponent,
  DeployJobRequest,
  DeployJobStatusResponse,
  DeploySkippedComponent,
  DestructiveDeployResult,
  DestructiveDeployStatusResponse,
  HitListComponentInput,
  StartCrossOrgDeployRequest,
  StartCrossOrgDeployResponse,
  StartDestructiveDeployRequest,
  StartDestructiveDeployResponse,
} from "../shared/deploy";
import { getDestructiveCompatibilityIssue } from "../shared/destructive-compatibility";
import type { OrgEnvironment } from "../shared/org";
import {
  extractFailedComponents,
  readDeployJob,
  runMetadataDeploy,
} from "./metadata-deploy-runner";
import type { DeployMetadataApi, RetrieveConnection, RetrieveLocator } from "./salesforce-ports";
import { ApiError } from "./api-error";
import { validateMemberName } from "./metadata-name";
import { redactSecrets } from "./redact-secrets";
import { defaultSleep } from "./util";
import { xmlEscape } from "./xml";

type DeployOperationState = {
  environment: OrgEnvironment;
  skipped: DeploySkippedComponent[];
  status: DestructiveDeployStatusResponse["status"];
  percentComplete: number;
  message: string;
  deployState?: string;
  componentsProcessed?: number;
  componentsTotal?: number;
  /** The Salesforce job id, once Salesforce has returned it. */
  jobId?: string;
  cancelRequested?: boolean;
  cancelJob?: () => Promise<unknown>;
  cancelAttempt?: Promise<void>;
  cancelError?: string;
  completedAt?: number;
  /** When pruning first saw the operation no longer running. Orders eviction. */
  settledAt?: number;
};

type DeployOperation = DeployOperationState & {
  kind: "destructive";
  result?: DestructiveDeployResult;
};
type CrossOrgDeployOperation = DeployOperationState & {
  kind: "cross-org";
  result?: CrossOrgDeployResult;
};
type MetadataDeployOperation = DeployOperation | CrossOrgDeployOperation;

export type DeployServiceApi = {
  startDestructiveDeploy(
    request: StartDestructiveDeployRequest,
  ): Promise<StartDestructiveDeployResponse>;
  getDestructiveDeployStatus(operationId: string): Promise<DestructiveDeployStatusResponse>;
  cancelDestructiveDeploy(operationId: string): Promise<CancelDestructiveDeployResponse>;
  startCrossOrgDeploy(request: StartCrossOrgDeployRequest): Promise<StartCrossOrgDeployResponse>;
  getCrossOrgDeployStatus(operationId: string): Promise<CrossOrgDeployStatusResponse>;
  getDeployJobStatus(request: DeployJobRequest): Promise<DeployJobStatusResponse>;
  cancelDeployJob(request: DeployJobRequest): Promise<CancelDeployJobResponse>;
  cancelCrossOrgDeploy(operationId: string): Promise<CancelCrossOrgDeployResponse>;
};

type DeployServiceOptions = {
  connectionFactory?: (username: string) => Promise<RetrieveConnection>;
  sleep?: (milliseconds: number) => Promise<void>;
  uuidFactory?: () => string;
  now?: () => number;
  completedOperationTtlMs?: number;
  maxSettledOperations?: number;
  onDeploySettled?: (username: string) => void;
};

const DEFAULT_COMPLETED_OPERATION_TTL_MS = 10 * 60 * 1000;
/** Finished and unknown operations kept for status and cancel. Running ones are not counted. */
const DEFAULT_MAX_SETTLED_OPERATIONS = 100;
const DEPLOY_STATUS_POLL_INTERVAL_MS = 3000;
const RETRIEVE_COMPONENT_YIELD_MS = 500;

export class DeployService implements DeployServiceApi {
  private readonly operations = new Map<string, MetadataDeployOperation>();
  private readonly connectionFactory: (username: string) => Promise<RetrieveConnection>;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly uuidFactory: () => string;
  private readonly now: () => number;
  private readonly completedOperationTtlMs: number;
  private readonly maxSettledOperations: number;
  private readonly onDeploySettled?: (username: string) => void;

  constructor(options: DeployServiceOptions = {}) {
    this.connectionFactory = options.connectionFactory ?? createSalesforceConnection;
    this.sleep = options.sleep ?? defaultSleep;
    this.uuidFactory = options.uuidFactory ?? randomUUID;
    this.now = options.now ?? Date.now;
    this.onDeploySettled = options.onDeploySettled;
    this.completedOperationTtlMs =
      options.completedOperationTtlMs ?? DEFAULT_COMPLETED_OPERATION_TTL_MS;
    this.maxSettledOperations = options.maxSettledOperations ?? DEFAULT_MAX_SETTLED_OPERATIONS;
  }

  async startDestructiveDeploy(
    request: StartDestructiveDeployRequest,
  ): Promise<StartDestructiveDeployResponse> {
    this.pruneOperations();
    const [supported, skipped] = partitionSupportedComponents(request.components);
    const operationId = this.uuidFactory();
    const environment = await this.resolveOrgEnvironment(request.target.username);
    const operation: DeployOperation = {
      kind: "destructive",
      environment,
      skipped,
      status: "pending",
      percentComplete: 0,
      message: "Preparing destructive deployment request.",
    };
    this.operations.set(operationId, operation);

    if (!supported.length) {
      operation.status = "failed";
      operation.percentComplete = 100;
      operation.message = "No deployable components were provided.";
      operation.completedAt = this.now();
      operation.result = {
        target: request.target,
        mode: request.mode,
        environment,
        success: false,
        state: "Failed",
        message: operation.message,
        skipped,
        failed: [],
      };
      return { operationId };
    }

    void this.runDestructiveOperation(operationId, request, supported);
    return { operationId };
  }

  async getDestructiveDeployStatus(operationId: string): Promise<DestructiveDeployStatusResponse> {
    this.pruneOperations();
    const operation = this.getOperation(operationId, "destructive");
    if (!operation) {
      throw new ApiError(404, "DEPLOY_OPERATION_NOT_FOUND", "Deploy operation not found.");
    }
    return {
      operationId,
      status: operation.status,
      percentComplete: operation.percentComplete,
      message: operation.cancelError
        ? `${operation.message} ${operation.cancelError}`
        : operation.message,
      jobId: operation.jobId,
      deployState: operation.deployState,
      componentsProcessed: operation.componentsProcessed,
      componentsTotal: operation.componentsTotal,
      result: operation.result,
    };
  }

  async cancelDestructiveDeploy(operationId: string): Promise<CancelDestructiveDeployResponse> {
    return this.cancelOperation(operationId, "destructive");
  }

  async startCrossOrgDeploy(
    request: StartCrossOrgDeployRequest,
  ): Promise<StartCrossOrgDeployResponse> {
    this.pruneOperations();
    if (request.source.username === request.target.username) {
      throw new ApiError(400, "INVALID_REQUEST", "Source and target orgs must be different.");
    }
    const [supported, skipped] = partitionSupportedComponents(request.components);
    const operationId = this.uuidFactory();
    const environment = await this.resolveOrgEnvironment(request.target.username);
    const operation: CrossOrgDeployOperation = {
      kind: "cross-org",
      environment,
      skipped,
      status: "pending",
      percentComplete: 0,
      message: "Preparing cross-org deployment request.",
    };
    this.operations.set(operationId, operation);

    if (!supported.length) {
      operation.status = "failed";
      operation.percentComplete = 100;
      operation.message = "No deployable components were provided.";
      operation.completedAt = this.now();
      operation.result = {
        source: request.source,
        target: request.target,
        mode: request.mode,
        environment,
        success: false,
        state: "Failed",
        message: operation.message,
        skipped,
        failed: [],
      };
      return { operationId };
    }

    void this.runCrossOrgOperation(operationId, request, supported);
    return { operationId };
  }

  async getCrossOrgDeployStatus(operationId: string): Promise<CrossOrgDeployStatusResponse> {
    this.pruneOperations();
    const operation = this.getOperation(operationId, "cross-org");
    if (!operation) {
      throw new ApiError(404, "DEPLOY_OPERATION_NOT_FOUND", "Deploy operation not found.");
    }
    return {
      operationId,
      status: operation.status,
      percentComplete: operation.percentComplete,
      message: operation.cancelError
        ? `${operation.message} ${operation.cancelError}`
        : operation.message,
      jobId: operation.jobId,
      deployState: operation.deployState,
      componentsProcessed: operation.componentsProcessed,
      componentsTotal: operation.componentsTotal,
      result: operation.result,
    };
  }

  async cancelCrossOrgDeploy(operationId: string): Promise<CancelCrossOrgDeployResponse> {
    return this.cancelOperation(operationId, "cross-org");
  }

  /** Reads a job from Salesforce, so it still works after a restart or for LWC saves. */
  async getDeployJobStatus(request: DeployJobRequest): Promise<DeployJobStatusResponse> {
    const connection = await this.connectionFactory(request.orgUsername);
    const job = await readDeployJob(connection.metadata, request.jobId);
    if (job.done) this.onDeploySettled?.(request.orgUsername);
    return { jobId: request.jobId, ...job };
  }

  async cancelDeployJob(request: DeployJobRequest): Promise<CancelDeployJobResponse> {
    const connection = await this.connectionFactory(request.orgUsername);
    try {
      await connection.metadata.cancelDeploy(request.jobId);
    } catch (error) {
      const message = error instanceof Error ? redactSecrets(error.message) : "Unknown error.";
      return {
        jobId: request.jobId,
        canceled: false,
        message: `Salesforce could not cancel the deploy: ${message}`,
      };
    }
    return {
      jobId: request.jobId,
      canceled: true,
      message: "Deploy cancel request sent. Check the status to confirm.",
    };
  }

  private async cancelOperation(
    operationId: string,
    kind: MetadataDeployOperation["kind"],
  ): Promise<CancelDeployResponse> {
    this.pruneOperations();
    const operation = this.getOperation(operationId, kind);
    if (!operation) {
      return {
        operationId,
        canceled: false,
        message: "Deploy operation not found.",
        operationNotFound: true,
      };
    }
    if (isCompletedStatus(operation.status)) {
      return { operationId, canceled: false, message: "Deploy operation already completed." };
    }
    operation.cancelRequested = true;
    if (operation.cancelError) {
      // Let an explicit cancel retry after a failed attempt.
      operation.cancelAttempt = undefined;
      operation.cancelError = undefined;
    }
    if (!operation.cancelJob) {
      return {
        operationId,
        canceled: true,
        message: "Deploy cancel queued until Salesforce returns the job ID.",
      };
    }
    await this.sendCancellation(operation);
    return operation.cancelError
      ? { operationId, canceled: false, message: operation.cancelError }
      : {
          operationId,
          canceled: true,
          message:
            operation.status === "unknown"
              ? "Deploy cancel request sent. Check Deployment Status in the org to confirm."
              : "Deploy cancel request sent. Waiting for Salesforce.",
        };
  }

  private sendCancellation(operation: MetadataDeployOperation) {
    const cancelJob = operation.cancelJob;
    if (!cancelJob) return;
    operation.cancelAttempt ??= Promise.resolve().then(async () => {
      try {
        await cancelJob();
      } catch (error) {
        const message = error instanceof Error ? redactSecrets(error.message) : "Unknown error.";
        operation.cancelError = `Salesforce could not cancel the deploy: ${message}`;
      }
    });
    return operation.cancelAttempt;
  }

  private trackJob(operation: MetadataDeployOperation, metadata: DeployMetadataApi, jobId: string) {
    operation.jobId = jobId;
    operation.cancelJob = async () => {
      await metadata.cancelDeploy(jobId);
    };
    if (operation.cancelRequested) void this.sendCancellation(operation);
  }

  private async runDestructiveOperation(
    operationId: string,
    request: StartDestructiveDeployRequest,
    supported: HitListComponentInput[],
  ) {
    const operation = this.getOperation(operationId, "destructive");
    if (!operation) return;
    operation.status = "running";
    operation.message = "Starting Metadata API deployment job.";

    try {
      const connection = await this.connectionFactory(request.target.username);
      const zipBuffer = await buildMetadataDeployZip(supported, connection.getApiVersion());
      const {
        payload: finalPayload,
        state,
        message: unknownMessage,
      } = await runMetadataDeploy({
        metadata: connection.metadata,
        zipBuffer,
        checkOnly: request.mode === "validate",
        sleep: this.sleep,
        pollIntervalMs: DEPLOY_STATUS_POLL_INTERVAL_MS,
        onProgress: (progress) => {
          operation.percentComplete = progress.percentComplete;
          operation.message = progress.message;
          operation.deployState = progress.state;
          operation.componentsProcessed = progress.processed;
          operation.componentsTotal = progress.total;
        },
        onJobId: (jobId) => this.trackJob(operation, connection.metadata, jobId),
      });
      const failed = extractFailedComponents(finalPayload);
      const outcome = resolveDeployOutcome(state, failed, unknownMessage);
      operation.status = outcome.status;
      // An unknown job does not expire, so it can still be cancelled.
      if (outcome.status !== "unknown") {
        operation.percentComplete = 100;
        operation.completedAt = this.now();
      }
      operation.result = {
        target: request.target,
        mode: request.mode,
        environment: operation.environment,
        success: outcome.success,
        state: outcome.resultState,
        message: outcome.success
          ? `${request.mode === "validate" ? "Validation" : "Deploy"} completed successfully for ${supported.length} component(s).`
          : (outcome.message ?? operation.message),
        skipped: operation.skipped,
        failed,
        rawResult: finalPayload,
      };
      operation.message = operation.result.message;
    } catch (error) {
      operation.status = "failed";
      operation.percentComplete = 100;
      operation.completedAt = this.now();
      operation.message =
        error instanceof Error ? redactSecrets(error.message) : "Destructive deploy failed.";
      operation.result = {
        target: request.target,
        mode: request.mode,
        environment: operation.environment,
        success: false,
        state: "Failed",
        message: operation.message,
        skipped: operation.skipped,
        failed: [],
      };
    } finally {
      if (request.mode === "deploy") this.onDeploySettled?.(request.target.username);
      if (operation.status !== "unknown") operation.cancelJob = undefined;
    }
  }

  private async runCrossOrgOperation(
    operationId: string,
    request: StartCrossOrgDeployRequest,
    supported: HitListComponentInput[],
  ) {
    const operation = this.getOperation(operationId, "cross-org");
    if (!operation) return;
    operation.status = "running";
    operation.message = "Retrieving source metadata from source org.";

    try {
      const sourceConnection = await this.connectionFactory(request.source.username);
      const targetConnection = await this.connectionFactory(request.target.username);
      const zipBuffer = await buildCrossOrgDeployZip(sourceConnection, supported);
      operation.message = "Starting cross-org Metadata API deployment job.";

      const {
        payload: finalPayload,
        state,
        message: unknownMessage,
      } = await runMetadataDeploy({
        metadata: targetConnection.metadata,
        zipBuffer,
        checkOnly: request.mode === "validate",
        sleep: this.sleep,
        pollIntervalMs: DEPLOY_STATUS_POLL_INTERVAL_MS,
        onProgress: (progress) => {
          operation.percentComplete = progress.percentComplete;
          operation.message = progress.message;
          operation.deployState = progress.state;
          operation.componentsProcessed = progress.processed;
          operation.componentsTotal = progress.total;
        },
        onJobId: (jobId) => this.trackJob(operation, targetConnection.metadata, jobId),
      });
      const failed = extractFailedComponents(finalPayload);
      const outcome = resolveDeployOutcome(state, failed, unknownMessage);
      operation.status = outcome.status;
      // An unknown job does not expire, so it can still be cancelled.
      if (outcome.status !== "unknown") {
        operation.percentComplete = 100;
        operation.completedAt = this.now();
      }
      operation.result = {
        source: request.source,
        target: request.target,
        mode: request.mode,
        environment: operation.environment,
        success: outcome.success,
        state: outcome.resultState,
        message: outcome.success
          ? `${request.mode === "validate" ? "Validation" : "Deploy"} completed successfully for ${supported.length} component(s).`
          : (outcome.message ?? operation.message),
        skipped: operation.skipped,
        failed,
        rawResult: finalPayload,
      };
      operation.message = operation.result.message;
    } catch (error) {
      operation.status = "failed";
      operation.percentComplete = 100;
      operation.completedAt = this.now();
      operation.message =
        error instanceof Error ? redactSecrets(error.message) : "Cross-org deploy failed.";
      operation.result = {
        source: request.source,
        target: request.target,
        mode: request.mode,
        environment: operation.environment,
        success: false,
        state: "Failed",
        message: operation.message,
        skipped: operation.skipped,
        failed: [],
      };
    } finally {
      if (request.mode === "deploy") this.onDeploySettled?.(request.target.username);
      if (operation.status !== "unknown") operation.cancelJob = undefined;
    }
  }

  private async resolveOrgEnvironment(username: string): Promise<OrgEnvironment> {
    try {
      const connection = await this.connectionFactory(username);
      const queryResult = await connection.query(
        "SELECT Id, IsSandbox, TrialExpirationDate FROM Organization",
      );
      const record = queryResult.records?.[0];
      if (!record) return "unknown";
      if (record.TrialExpirationDate) return "scratch";
      return record.IsSandbox ? "sandbox" : "production";
    } catch {
      return "unknown";
    }
  }

  private getOperation<Kind extends MetadataDeployOperation["kind"]>(
    operationId: string,
    kind: Kind,
  ) {
    const operation = this.operations.get(operationId);
    if (operation?.kind === kind) {
      return operation as Extract<MetadataDeployOperation, { kind: Kind }>;
    }
  }

  private pruneOperations() {
    const now = this.now();
    const settled: Array<{ operationId: string; settledAt: number }> = [];
    for (const [operationId, operation] of this.operations.entries()) {
      if (
        operation.completedAt !== undefined &&
        now - operation.completedAt > this.completedOperationTtlMs
      ) {
        this.operations.delete(operationId);
      } else if (operation.status !== "pending" && operation.status !== "running") {
        operation.settledAt ??= operation.completedAt ?? now;
        settled.push({ operationId, settledAt: operation.settledAt });
      }
    }
    // Longest finished first. Unknown operations have no expiry, so this is what bounds them.
    settled.sort((left, right) => left.settledAt - right.settledAt);
    const excess = Math.max(0, settled.length - this.maxSettledOperations);
    for (const { operationId } of settled.slice(0, excess)) this.operations.delete(operationId);
  }
}

async function buildCrossOrgDeployZip(
  sourceConnection: RetrieveConnection,
  components: HitListComponentInput[],
) {
  const outputZip = new JSZip();
  const apiVersion = sourceConnection.getApiVersion();
  const byType = new Map<string, string[]>();
  configureRetrievePolling(sourceConnection);

  const componentYieldMs = resolveRetrieveComponentYieldMs();
  for (let index = 0; index < components.length; index += 1) {
    const component = components[index];
    const locator = sourceConnection.metadata.retrieve({
      apiVersion,
      unpackaged: {
        types: [{ name: component.metadataType, members: [component.fullName] }],
        version: apiVersion,
      },
    });
    const result = await completeRetrieveLocator(locator, component);
    if (!result.zipFile) {
      throw new Error(
        `Could not retrieve ${component.metadataType}:${component.fullName} from source org. The component may not exist or may not be retrievable.`,
      );
    }
    const componentZip = await JSZip.loadAsync(Buffer.from(result.zipFile, "base64"));
    for (const [fileName, file] of Object.entries(componentZip.files)) {
      if (file.dir || fileName === "package.xml") continue;
      const normalizedFileName = normalizeRetrievedDeployPath(fileName);
      const nextSource = await file.async("nodebuffer");
      const existing = outputZip.file(normalizedFileName);
      if (!existing) {
        outputZip.file(normalizedFileName, nextSource);
        continue;
      }

      const existingSource = await existing.async("nodebuffer");
      if (
        shouldKeepExistingDeployFile(
          normalizedFileName,
          existingSource.toString("utf8"),
          nextSource.toString("utf8"),
        )
      ) {
        continue;
      }
      outputZip.file(normalizedFileName, nextSource);
    }
    const members = byType.get(component.metadataType) ?? [];
    members.push(component.fullName);
    byType.set(component.metadataType, members);
    if (componentYieldMs > 0 && index < components.length - 1) {
      await defaultSleep(componentYieldMs);
    }
  }

  outputZip.file("package.xml", buildPackageXmlFromTypes(byType, apiVersion));
  return outputZip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

export function resolveRetrieveComponentYieldMs() {
  // Number("") is 0, which would turn the pause off, so blank counts as unset.
  const raw = process.env.MAVMETA_RETRIEVE_COMPONENT_YIELD_MS?.trim();
  if (raw) {
    const configured = Number(raw);
    if (Number.isFinite(configured) && configured >= 0) return configured;
  }
  return process.env.NODE_ENV === "test" ? 0 : RETRIEVE_COMPONENT_YIELD_MS;
}

async function completeRetrieveLocator(locator: RetrieveLocator, component: HitListComponentInput) {
  let emittedError: Error | undefined;
  const errorListener = (error: Error) => {
    emittedError = error;
  };

  locator.on?.("error", errorListener);
  try {
    return await locator.complete();
  } catch (error) {
    const resolvedError =
      error instanceof Error
        ? error
        : (emittedError ??
          new Error(
            `Unknown retrieve failure for ${component.metadataType}:${component.fullName}.`,
          ));
    throw new Error(
      `Source retrieve failed for ${component.metadataType}:${component.fullName}: ${redactSecrets(resolvedError.message)}`,
    );
  } finally {
    if (locator.off) {
      locator.off("error", errorListener);
    } else {
      locator.removeListener?.("error", errorListener);
    }
  }
}

function partitionSupportedComponents(components: HitListComponentInput[]) {
  const supported: HitListComponentInput[] = [];
  const skipped: DeploySkippedComponent[] = [];
  for (const sent of components) {
    const component = {
      metadataType: sent.metadataType.trim(),
      fullName: sent.fullName.trim(),
    };
    if (!component.metadataType || !component.fullName) {
      skipped.push({
        metadataType: component.metadataType,
        fullName: component.fullName,
        reason: "Missing metadata type or full name.",
      });
      continue;
    }
    if (!validateMemberName(sent.fullName)) {
      skipped.push({
        metadataType: component.metadataType,
        fullName: component.fullName,
        reason: "Invalid metadata full name.",
      });
      continue;
    }
    const compatibilityIssue = getDestructiveCompatibilityIssue(component.metadataType);
    if (compatibilityIssue) {
      skipped.push({
        metadataType: component.metadataType,
        fullName: component.fullName,
        reason: compatibilityIssue,
      });
      continue;
    }
    supported.push(component);
  }
  return [supported, skipped] as const;
}

async function buildMetadataDeployZip(components: HitListComponentInput[], apiVersion: string) {
  const zip = new JSZip();
  zip.file("package.xml", buildPackageXml(apiVersion));
  zip.file("destructiveChanges.xml", buildDestructiveXml(components, apiVersion));
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

function buildPackageXml(apiVersion: string) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Package xmlns="http://soap.sforce.com/2006/04/metadata">',
    `  <version>${xmlEscape(apiVersion)}</version>`,
    "</Package>",
  ].join("\n");
}

function buildPackageXmlFromTypes(byType: Map<string, string[]>, apiVersion: string) {
  const typeBlocks = Array.from(byType.entries())
    .sort((left, right) => left[0].localeCompare(right[0]))
    .map(([metadataType, members]) => {
      const lines = members
        .sort((left, right) => left.localeCompare(right))
        .map((member) => `    <members>${xmlEscape(member)}</members>`)
        .join("\n");
      return `  <types>\n${lines}\n    <name>${xmlEscape(metadataType)}</name>\n  </types>`;
    })
    .join("\n");
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Package xmlns="http://soap.sforce.com/2006/04/metadata">',
    typeBlocks,
    `  <version>${xmlEscape(apiVersion)}</version>`,
    "</Package>",
  ].join("\n");
}

function buildDestructiveXml(components: HitListComponentInput[], apiVersion: string) {
  const byType = new Map<string, string[]>();
  for (const component of components) {
    const entries = byType.get(component.metadataType) ?? [];
    entries.push(component.fullName);
    byType.set(component.metadataType, entries);
  }
  return buildPackageXmlFromTypes(byType, apiVersion);
}

function isCompletedStatus(status: DeployOperation["status"] | CrossOrgDeployOperation["status"]) {
  return status === "succeeded" || status === "failed" || status === "canceled";
}

function resolveDeployOutcome(
  state: string,
  failed: DeployFailedComponent[],
  unknownMessage?: string,
) {
  if (state === "Unknown")
    return {
      success: false,
      status: "unknown" as const,
      resultState: "Unknown" as const,
      message: unknownMessage,
    };
  if (state === "Succeeded")
    return {
      success: true,
      status: "succeeded" as const,
      resultState: "Succeeded" as const,
      message: undefined,
    };
  if (state === "Canceled")
    return {
      success: false,
      status: "canceled" as const,
      resultState: "Canceled" as const,
      message: "Salesforce canceled the deploy.",
    };
  if (state === "SucceededPartial") {
    const summary = failed.length
      ? `Deploy completed with partial failures (${failed.length} component failure${failed.length === 1 ? "" : "s"}).`
      : "Deploy completed with partial failures.";
    return {
      success: false,
      status: "failed" as const,
      resultState: "PartiallySucceeded" as const,
      message: summary,
    };
  }
  return {
    success: false,
    status: "failed" as const,
    resultState: "Failed" as const,
    message: undefined,
  };
}

function normalizeRetrievedDeployPath(fileName: string) {
  const normalized = fileName.startsWith("unpackaged/")
    ? fileName.slice("unpackaged/".length)
    : fileName;
  const sanitized = normalized.replaceAll("\\", "/");
  if (sanitized.startsWith("/") || sanitized.includes("\0")) {
    throw new Error(`Unsafe retrieved path: ${fileName}`);
  }
  const rawSegments = sanitized.split("/");
  if (rawSegments.some((segment) => segment === "..")) {
    throw new Error(`Unsafe retrieved path: ${fileName}`);
  }
  const normalizedPosix = path.posix.normalize(sanitized);
  if (normalizedPosix.startsWith("../") || normalizedPosix === "..") {
    throw new Error(`Unsafe retrieved path: ${fileName}`);
  }
  return normalizedPosix;
}

function shouldKeepExistingDeployFile(
  fileName: string,
  existingSource: string,
  nextSource: string,
) {
  const isCustomObjectMetadataFile =
    fileName.endsWith(".object") || fileName.endsWith(".object-meta.xml");
  if (!isCustomObjectMetadataFile) {
    return false;
  }

  const existingHasLabel = hasTopLevelCustomObjectLabel(existingSource);
  const nextHasLabel = hasTopLevelCustomObjectLabel(nextSource);
  if (existingHasLabel && !nextHasLabel) {
    return true;
  }

  // Prefer richer object payload when both include labels.
  return existingHasLabel && nextHasLabel && existingSource.length >= nextSource.length;
}

function hasTopLevelCustomObjectLabel(source: string) {
  const labelIndex = source.indexOf("<label>");
  if (labelIndex < 0) return false;
  const fieldsIndex = source.indexOf("<fields>");
  return fieldsIndex < 0 || labelIndex < fieldsIndex;
}
