import { PREVIEW_ROW_LIMIT, QUERY_MORE_ROW_BUDGET } from "../shared/soql";
import { createSalesforceConnection } from "./salesforce-connection";

import { ApiError } from "./api-error";
import { requestSalesforce } from "./salesforce-request";
import type { QueryPage, SoqlConnection } from "./salesforce-ports";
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
import { toErrorMessage } from "./util";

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
  getBulkQueryResult(request: BulkQueryResultRequest): Promise<AsyncIterable<Uint8Array>>;
};

export class SoqlService implements SoqlServiceApi {
  private readonly connectionFactory: (username: string) => Promise<SoqlConnection>;
  private readonly fetcher: typeof fetch;
  private readonly describeGlobalCache = new Map<string, DescribeGlobalResponse>();
  private readonly describeObjectCache = new Map<string, DescribeObjectResponse>();
  private cacheGeneration = 0;

  constructor(options: SoqlServiceOptions = {}) {
    this.connectionFactory = options.connectionFactory ?? createSalesforceConnection;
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
        return { valid: false, message: toErrorMessage(error, "SOQL validation failed.") };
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
      const page = await connection.queryMore(request.nextRecordsUrl);
      const all = await readRemainingPages(connection, page);
      return { ...all, totalSize: 0 };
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

    const all = await readRemainingPages(connection, firstPage);
    return { ...all, totalSize: firstPage.totalSize };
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

  async getBulkQueryResult(request: BulkQueryResultRequest): Promise<AsyncIterable<Uint8Array>> {
    const connection = await this.connectionFactory(request.username);
    const path = `/${bulkJobPath(request.jobId)}/results`;
    const fetchPage = (locator?: string) =>
      this.requestBulkQuery(
        connection,
        locator ? `${path}?locator=${encodeURIComponent(locator)}` : path,
        { headers: { Accept: "text/csv" } },
      );
    // Read before returning, so a failing first page still gets an ordinary error response.
    return streamBulkPages(await fetchPage(), fetchPage);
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

/** Passes result pages through as they arrive, under a single header row. */
async function* streamBulkPages(
  firstPage: Response,
  fetchPage: (locator: string) => Promise<Response>,
): AsyncGenerator<Uint8Array> {
  let response = firstPage;
  let isRepeatedHeader = false;
  for (;;) {
    for await (let chunk of response.body ?? []) {
      // Every page repeats the header row.
      if (isRepeatedHeader) {
        const newline = chunk.indexOf("\n".charCodeAt(0));
        if (newline === -1) continue;
        chunk = chunk.subarray(newline + 1);
        isRepeatedHeader = false;
      }
      if (chunk.length) yield chunk;
    }
    const locator = response.headers.get("sforce-locator");
    if (!locator || locator === "null") return;
    response = await fetchPage(locator);
    isRepeatedHeader = true;
  }
}

function assertWithinRowBudget(rows: number) {
  if (rows <= QUERY_MORE_ROW_BUDGET) return;
  throw new ApiError(
    413,
    "RESULT_TOO_LARGE",
    `The query returns more than ${QUERY_MORE_ROW_BUDGET.toLocaleString("en-US")} rows. Use the bulk export (Download CSV), or add LIMIT or filters.`,
  );
}

/** Follows `queryMore` from a page to the end, within the row budget. */
async function readRemainingPages(connection: SoqlConnection, firstPage: QueryPage) {
  assertWithinRowBudget(firstPage.totalSize);
  let page = firstPage;
  let records = sanitizeRecords(page.records);
  assertWithinRowBudget(records.length);
  while (!page.done && page.nextRecordsUrl) {
    page = await connection.queryMore(page.nextRecordsUrl);
    records = records.concat(sanitizeRecords(page.records));
    assertWithinRowBudget(records.length);
  }
  return { records, done: page.done, nextRecordsUrl: page.nextRecordsUrl };
}

function bulkJobPath(jobId: string): string {
  if (!/^[a-zA-Z0-9]{15,18}$/.test(jobId)) {
    throw new ApiError(400, "INVALID_REQUEST", "Bulk query job ID is not valid.");
  }
  return jobId;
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
