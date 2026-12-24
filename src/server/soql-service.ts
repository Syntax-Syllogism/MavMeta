import { PREVIEW_ROW_LIMIT } from "../shared/soql";
import { createSalesforceConnection } from "./salesforce-connection";

import { ApiError } from "./api-error";
import { requestSalesforce } from "./salesforce-request";
import type { SoqlConnection } from "./salesforce-ports";
import { runToolingQuery } from "./tooling-query";
import type {
  BulkQueryResultRequest,
  BulkQueryStatusRequest,
  BulkQueryStatusResponse,
  DescribeGlobalRequest,
  DescribeGlobalResponse,
  DescribeObjectRequest,
  DescribeObjectResponse,
  RunQueryRequest,
  RunQueryResponse,
  StartBulkQueryRequest,
  StartBulkQueryResponse,
  ValidateQueryRequest,
  ValidateQueryResponse,
} from "../shared/soql";

/** Result pages can be large, so allow longer than an ordinary API call. */
const BULK_REQUEST_TIMEOUT_MS = 120_000;

type SoqlServiceOptions = {
  connectionFactory?: (username: string) => Promise<SoqlConnection>;
  fetcher?: typeof fetch;
};

export type SoqlServiceApi = {
  clearOrgCache?(username: string): void;
  describeGlobal(request: DescribeGlobalRequest): Promise<DescribeGlobalResponse>;
  describeObject(request: DescribeObjectRequest): Promise<DescribeObjectResponse>;
  validateQuery(request: ValidateQueryRequest): Promise<ValidateQueryResponse>;
  runQuery(request: RunQueryRequest): Promise<RunQueryResponse>;
  startBulkQuery(request: StartBulkQueryRequest): Promise<StartBulkQueryResponse>;
  getBulkQueryStatus(request: BulkQueryStatusRequest): Promise<BulkQueryStatusResponse>;
  getBulkQueryResult(request: BulkQueryResultRequest): Promise<string>;
};

export class SoqlService implements SoqlServiceApi {
  private readonly connectionFactory: (username: string) => Promise<SoqlConnection>;
  private readonly fetcher: typeof fetch;
  private readonly describeGlobalCache = new Map<string, DescribeGlobalResponse>();
  private readonly describeObjectCache = new Map<string, DescribeObjectResponse>();
  private cacheGeneration = 0;

  constructor(options: SoqlServiceOptions = {}) {
    this.connectionFactory = options.connectionFactory ?? createConnection;
    this.fetcher = options.fetcher ?? fetch;
  }

  /** Drops the org's cached describes, including any that are still in flight. */
  clearOrgCache(username: string) {
    this.cacheGeneration++;
    for (const cache of [this.describeGlobalCache, this.describeObjectCache]) {
      for (const key of cache.keys()) {
        if (key.startsWith(`${username}::`)) cache.delete(key);
      }
    }
  }

  async describeGlobal(request: DescribeGlobalRequest): Promise<DescribeGlobalResponse> {
    const cacheKey = `${request.username}::${request.api}`;
    const cached = this.describeGlobalCache.get(cacheKey);
    if (cached) return cached;
    const generation = this.cacheGeneration;

    const connection = await this.connectionFactory(request.username);
    const raw =
      request.api === "tooling"
        ? await connection.tooling.describeGlobal()
        : await connection.describeGlobal();
    const sobjects = (raw.sobjects ?? [])
      .filter((sobject) => {
        if (sobject.queryable !== true || typeof sobject.name !== "string") return false;
        const label = (sobject.label ?? "").toUpperCase();
        const apiName = sobject.name.toUpperCase();
        return !label.includes("__MISSING LABEL__") && !apiName.includes("__MISSING LABEL__");
      })
      .map((sobject) => ({
        apiName: sobject.name ?? "",
        label: sobject.label ?? sobject.name ?? "",
        custom: sobject.custom === true,
        queryable: sobject.queryable === true,
        keyPrefix: sobject.keyPrefix ?? undefined,
      }))
      .sort((left, right) => left.label.localeCompare(right.label));
    const response = { sobjects };
    if (generation === this.cacheGeneration) this.describeGlobalCache.set(cacheKey, response);
    return response;
  }

  async describeObject(request: DescribeObjectRequest): Promise<DescribeObjectResponse> {
    const cacheKey = `${request.username}::${request.api}::${request.sobject.toLowerCase()}`;
    const cached = this.describeObjectCache.get(cacheKey);
    if (cached) return cached;
    const generation = this.cacheGeneration;

    const connection = await this.connectionFactory(request.username);
    const raw =
      request.api === "tooling"
        ? await connection.tooling.describe(request.sobject)
        : await connection.describe(request.sobject);
    const response = {
      sobject: request.sobject,
      fields: (raw.fields ?? [])
        .filter((field) => typeof field.name === "string")
        .map((field) => {
          const picklistValues = (field.picklistValues ?? [])
            .map((value) => value.value)
            .filter((value): value is string => typeof value === "string");
          return {
            apiName: field.name ?? "",
            label: field.label ?? field.name ?? "",
            type: field.type ?? "unknown",
            length: field.length,
            nillable: field.nillable !== false,
            filterable: field.filterable === true,
            sortable: field.sortable === true,
            picklistValues: picklistValues.length ? picklistValues : undefined,
            relationshipName: field.relationshipName ?? undefined,
            referenceTo: field.referenceTo ?? undefined,
          };
        })
        .sort((left, right) => left.label.localeCompare(right.label)),
    };
    if (generation === this.cacheGeneration) this.describeObjectCache.set(cacheKey, response);
    return response;
  }

  async validateQuery(request: ValidateQueryRequest): Promise<ValidateQueryResponse> {
    const trimmed = request.soql.trim();
    if (!trimmed) {
      throw new ApiError(400, "INVALID_REQUEST", "SOQL query must be a non-empty string.");
    }
    const connection = await this.connectionFactory(request.username);
    if (request.api === "tooling") {
      const toolingSoql = ensureToolingValidationLimit(trimmed);
      try {
        await runToolingQuery(connection, toolingSoql, this.fetcher);
        return { valid: true };
      } catch (error) {
        return { valid: false, message: toErrorMessage(error) };
      }
    }

    const encoded = encodeURIComponent(trimmed);
    const version = connection.getApiVersion();
    const response = await requestSalesforce(
      connection,
      `/services/data/v${version}/query/?explain=${encoded}`,
      this.fetcher,
      { method: "GET", headers: { Accept: "application/json" } },
    );

    if (response.ok) return { valid: true };
    const message = await readFetchError(response);
    return { valid: false, message };
  }

  async runQuery(request: RunQueryRequest): Promise<RunQueryResponse> {
    const connection = await this.connectionFactory(request.username);
    if (request.nextRecordsUrl) {
      if (request.api === "tooling") {
        throw new ApiError(
          400,
          "TOOLING_QUERYMORE_UNSUPPORTED",
          "Tooling API pagination is not supported for this object. Add LIMIT to keep results in one batch.",
        );
      }
      let page = await connection.queryMore(request.nextRecordsUrl);
      let records = sanitizeRecords(page.records);
      let nextRecordsUrl = page.nextRecordsUrl;
      let done = page.done;
      while (!done && nextRecordsUrl) {
        page = await connection.queryMore(nextRecordsUrl);
        records = records.concat(sanitizeRecords(page.records));
        nextRecordsUrl = page.nextRecordsUrl;
        done = page.done;
      }
      return {
        records,
        totalSize: 0,
        done,
        nextRecordsUrl,
      };
    }

    const queryText = request.previewLimit
      ? applyPreviewLimit(request.soql, request.previewLimit)
      : request.soql;
    const firstPage =
      request.api === "tooling"
        ? await runToolingQuery(connection, queryText, this.fetcher)
        : await connection.query(queryText);

    if (request.previewLimit) {
      const records = sanitizeRecords(firstPage.records).slice(
        0,
        Math.min(request.previewLimit, PREVIEW_ROW_LIMIT),
      );
      return {
        records,
        totalSize: firstPage.totalSize,
        done: firstPage.done,
        nextRecordsUrl: firstPage.nextRecordsUrl,
      };
    }

    if (request.includeAllPages !== true) {
      return {
        records: sanitizeRecords(firstPage.records),
        totalSize: firstPage.totalSize,
        done: firstPage.done,
        nextRecordsUrl: firstPage.nextRecordsUrl,
      };
    }
    if (request.api === "tooling") {
      return {
        records: sanitizeRecords(firstPage.records),
        totalSize: firstPage.totalSize,
        done: firstPage.done,
        nextRecordsUrl: firstPage.nextRecordsUrl,
      };
    }

    let records = sanitizeRecords(firstPage.records);
    let nextRecordsUrl = firstPage.nextRecordsUrl;
    let done = firstPage.done;
    while (!done && nextRecordsUrl) {
      const page = await connection.queryMore(nextRecordsUrl);
      records = records.concat(sanitizeRecords(page.records));
      nextRecordsUrl = page.nextRecordsUrl;
      done = page.done;
    }

    return {
      records,
      totalSize: firstPage.totalSize,
      done,
      nextRecordsUrl,
    };
  }

  // Bulk API 2.0 query jobs are called over REST. The SDK's `bulk2.query()` waits
  // for the job and returns records, so it cannot start a job and hand back its id.
  async startBulkQuery(request: StartBulkQueryRequest): Promise<StartBulkQueryResponse> {
    const connection = await this.connectionFactory(request.username);
    const response = await this.requestBulkQuery(connection, "", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ operation: "query", query: request.soql }),
    });
    const { id } = (await response.json()) as { id?: string };
    if (!id) {
      throw new ApiError(500, "BULK_START_FAILED", "Bulk query job did not return an id.");
    }
    return { jobId: id };
  }

  async getBulkQueryStatus(request: BulkQueryStatusRequest): Promise<BulkQueryStatusResponse> {
    const connection = await this.connectionFactory(request.username);
    const response = await this.requestBulkQuery(connection, `/${bulkJobPath(request.jobId)}`, {
      headers: { Accept: "application/json" },
    });
    const status = (await response.json()) as { state: string; numberRecordsProcessed?: number };
    return {
      jobId: request.jobId,
      state: status.state,
      recordsProcessed: status.numberRecordsProcessed,
    };
  }

  async getBulkQueryResult(request: BulkQueryResultRequest): Promise<string> {
    const connection = await this.connectionFactory(request.username);
    const path = `/${bulkJobPath(request.jobId)}/results`;
    let csv = "";
    let locator: string | null = null;
    do {
      const response: Response = await this.requestBulkQuery(
        connection,
        locator ? `${path}?locator=${encodeURIComponent(locator)}` : path,
        { headers: { Accept: "text/csv" } },
      );
      const page = await response.text();
      // Every page repeats the header row.
      csv += locator ? page.slice(page.indexOf("\n") + 1) : page;
      locator = response.headers.get("sforce-locator");
    } while (locator && locator !== "null");
    return csv;
  }

  private async requestBulkQuery(
    connection: SoqlConnection,
    path: string,
    init: { method?: string; headers: Record<string, string>; body?: string },
  ): Promise<Response> {
    const response = await requestSalesforce(
      connection,
      `/services/data/v${connection.getApiVersion()}/jobs/query${path}`,
      this.fetcher,
      { method: "GET", ...init },
      BULK_REQUEST_TIMEOUT_MS,
    );
    if (!response.ok) {
      throw new ApiError(response.status, "BULK_QUERY_FAILED", await readFetchError(response));
    }
    return response;
  }
}

function bulkJobPath(jobId: string): string {
  if (!/^[a-zA-Z0-9]{15,18}$/.test(jobId)) {
    throw new ApiError(400, "INVALID_REQUEST", "Bulk query job ID is not valid.");
  }
  return jobId;
}

async function createConnection(username: string): Promise<SoqlConnection> {
  return createSalesforceConnection(username);
}

function sanitizeRecords(records: Array<Record<string, unknown>>) {
  return records.map((record) => {
    const sanitized = { ...record };
    delete sanitized.attributes;
    return sanitized;
  });
}

function ensureToolingValidationLimit(soql: string): string {
  return applyPreviewLimit(soql, 1);
}

function applyPreviewLimit(soql: string, previewLimit: number): string {
  const normalizedLimit = Math.max(0, Math.min(previewLimit, PREVIEW_ROW_LIMIT));
  const trailingModifierMatch = soql.match(/\s+FOR\s+(VIEW|UPDATE)\s*$/i);
  const trailingModifier = trailingModifierMatch?.[0] ?? "";
  const withoutTrailingModifier = trailingModifier ? soql.slice(0, -trailingModifier.length) : soql;

  const limitMatch = withoutTrailingModifier.match(/\s+\bLIMIT\s+(\d+)\b(\s+OFFSET\s+\d+)?\s*$/i);
  if (limitMatch) {
    const existing = Number(limitMatch[1]);
    const offsetPart = limitMatch[2] ?? "";
    const replacement = ` LIMIT ${Math.min(existing, normalizedLimit)}${offsetPart}`;
    return `${withoutTrailingModifier.replace(/\s+\bLIMIT\s+\d+\b(\s+OFFSET\s+\d+)?\s*$/i, replacement)}${trailingModifier}`;
  }

  return `${withoutTrailingModifier} LIMIT ${normalizedLimit}${trailingModifier}`;
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return "SOQL validation failed.";
}

async function readFetchError(response: Response): Promise<string> {
  try {
    const payload = (await response.json()) as Array<{ message?: string }> | { message?: string };
    if (Array.isArray(payload)) {
      return payload[0]?.message ?? `Validation failed (${response.status}).`;
    }
    return payload.message ?? `Validation failed (${response.status}).`;
  } catch {
    return `Validation failed (${response.status}).`;
  }
}
