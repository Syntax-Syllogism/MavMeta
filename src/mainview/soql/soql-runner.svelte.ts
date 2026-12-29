import { PREVIEW_ROW_LIMIT, type SoqlApiType } from "../../shared/soql";
import type { backendClient } from "../backend/backend-client";
import { parseCsv, toCsv } from "./soql-csv";

/** Above this, results are not rendered, and a REST export goes through the Bulk API. */
export const MAX_INTERACTIVE_ROWS = 10000;
/** Converting to JSON parses the whole file in memory. */
export const MAX_JSON_SOURCE_BYTES = 100 * 1024 * 1024;
export const TOOLING_DEFAULT_LIMIT = 2000;
export const BULK_POLL_ATTEMPTS = 900;
export const BULK_POLL_INTERVAL_MS = 2000;

export type SoqlRunnerClient = Pick<
  typeof backendClient,
  | "soqlValidate"
  | "soqlRun"
  | "soqlBulkStart"
  | "soqlBulkStatus"
  | "soqlBulkDownloadUrl"
  | "soqlBulkResultText"
>;

export type SoqlRunnerOptions = {
  client: SoqlRunnerClient;
  /** Whether results for this org still apply: it is active and the tool is mounted. */
  isCurrent: (username: string) => boolean;
  /** Production orgs validate as the query is typed, but run only on request. */
  isProduction: () => boolean;
  saveFile: (content: string, fileName: string, contentType: string) => void;
  saveUrl: (url: string, fileName: string) => void;
  notify: (message: string) => void;
};

export type SoqlQuery = { username: string; api: SoqlApiType; soql: string };
export type ExportFormat = "csv" | "json";

export function isAggregateQuery(soql: string): boolean {
  return /\bgroup\s+by\b/i.test(soql) || /\bcount\s*\(/i.test(soql);
}

export function ensureToolingLimit(
  soql: string,
  limit: number,
): { soql: string; applied: boolean } {
  if (/\bLIMIT\s+\d+\b/i.test(soql)) {
    return { soql, applied: false };
  }
  const trailingModifierMatch = soql.match(/\s+FOR\s+(VIEW|UPDATE)\s*$/i);
  if (!trailingModifierMatch) {
    return { soql: `${soql} LIMIT ${limit}`, applied: true };
  }
  const trailingModifier = trailingModifierMatch[0];
  const withoutTrailing = soql.slice(0, -trailingModifier.length);
  return { soql: `${withoutTrailing} LIMIT ${limit}${trailingModifier}`, applied: true };
}

/**
 * Validates, runs and exports SOQL, and holds what those produce.
 *
 * Ordering: `reset()` is called when the org, API or SObject changes and drops every
 * response still in flight. Between resets, a newer validation or preview replaces an
 * older one, and so does a newer full query or export.
 */
export class SoqlRunner {
  private readonly options!: SoqlRunnerOptions;

  previewRows = $state<Record<string, unknown>[]>([]);
  fullRows = $state<Record<string, unknown>[]>([]);
  validation = $state<string | undefined>();
  actionMessage = $state<string | undefined>();
  tooLargeInteractive = $state(false);
  isRunningFull = $state(false);
  isExporting = $state(false);

  private lastCheckedSoql = "";
  private requestVersion = 0;
  private contextVersion = 0;
  private fullQueryRequest = 0;
  private exportRequest = 0;

  constructor(options: SoqlRunnerOptions) {
    this.options = options;
  }

  reset() {
    this.contextVersion += 1;
    this.requestVersion += 1;
    this.isRunningFull = false;
    this.isExporting = false;
    this.previewRows = [];
    this.fullRows = [];
    this.tooLargeInteractive = false;
    this.validation = undefined;
    this.actionMessage = undefined;
    this.lastCheckedSoql = "";
  }

  /** Supersedes older validations and previews; the result says whether this one still applies. */
  private startPreviewRequest(username: string): () => boolean {
    const version = ++this.requestVersion;
    return () => version === this.requestVersion && this.options.isCurrent(username);
  }

  async validateAndMaybePreview({ username, api, soql }: SoqlQuery) {
    if (soql === this.lastCheckedSoql) {
      return;
    }

    const isCurrent = this.startPreviewRequest(username);
    const { client } = this.options;

    try {
      const result = await client.soqlValidate({ username, api, soql });
      if (!isCurrent()) return;
      this.lastCheckedSoql = soql;
      this.validation = result.valid ? "Valid" : (result.message ?? "Invalid query");
      if (!result.valid || this.options.isProduction()) {
        if (!result.valid) this.previewRows = [];
        return;
      }

      const run = await client.soqlRun({
        username,
        api,
        soql,
        previewLimit: PREVIEW_ROW_LIMIT,
      });
      if (!isCurrent()) return;
      this.previewRows = run.records;
    } catch (error) {
      if (!isCurrent()) return;
      this.validation = error instanceof Error ? error.message : "SOQL validation failed.";
      this.previewRows = [];
    }
  }

  async runPreview({ username, api, soql }: SoqlQuery) {
    const isCurrent = this.startPreviewRequest(username);
    try {
      const run = await this.options.client.soqlRun({
        username,
        api,
        soql,
        previewLimit: PREVIEW_ROW_LIMIT,
      });
      if (!isCurrent()) return;
      this.previewRows = run.records;
      this.validation = "Valid";
      this.actionMessage = "Preview updated.";
    } catch (error) {
      if (!isCurrent()) return;
      this.validation = error instanceof Error ? error.message : "Preview failed.";
      this.previewRows = [];
    }
  }

  async runFullQuery({ username, api, soql }: SoqlQuery) {
    const { client } = this.options;
    const request = ++this.fullQueryRequest;
    const context = this.contextVersion;
    const isCurrent = () =>
      request === this.fullQueryRequest &&
      context === this.contextVersion &&
      this.options.isCurrent(username);
    this.isRunningFull = true;
    this.tooLargeInteractive = false;
    this.actionMessage = "Running full query...";
    try {
      const toolingLimit =
        api === "tooling" ? ensureToolingLimit(soql, TOOLING_DEFAULT_LIMIT) : undefined;
      const runSoql = toolingLimit?.soql ?? soql;
      const first = await client.soqlRun({
        username,
        api,
        soql: runSoql,
        includeAllPages: false,
      });
      if (!isCurrent()) return;
      if (first.totalSize > MAX_INTERACTIVE_ROWS) {
        this.fullRows = [];
        this.tooLargeInteractive = true;
        this.actionMessage =
          api === "tooling"
            ? `Tooling query returned ${first.totalSize} rows. Narrow the query or switch to REST before exporting.`
            : `Query returned ${first.totalSize} rows. Use CSV/JSON export for large result sets.`;
        return;
      }

      if (first.done || !first.nextRecordsUrl) {
        this.fullRows = first.records;
        this.tooLargeInteractive = false;
        this.actionMessage = toolingLimit?.applied
          ? `Loaded ${first.records.length} records (Tooling LIMIT ${TOOLING_DEFAULT_LIMIT} applied).`
          : `Loaded ${first.records.length} records.`;
        return;
      }

      if (api === "tooling") {
        this.fullRows = first.records;
        this.tooLargeInteractive = false;
        this.actionMessage =
          "Tooling returned a partial batch. This object does not support queryMore(); add/adjust LIMIT to refine results.";
        return;
      }

      const remainder = await client.soqlRun({
        username,
        api,
        soql: runSoql,
        includeAllPages: true,
        nextRecordsUrl: first.nextRecordsUrl,
      });
      if (!isCurrent()) return;
      this.fullRows = first.records.concat(remainder.records);
      this.tooLargeInteractive = false;
      this.actionMessage = `Loaded ${this.fullRows.length} records.`;
    } catch (error) {
      if (!isCurrent()) return;
      this.actionMessage = error instanceof Error ? error.message : "Query run failed.";
      this.fullRows = [];
      this.tooLargeInteractive = false;
    } finally {
      if (isCurrent()) this.isRunningFull = false;
    }
  }

  async exportData({ username, api, soql }: SoqlQuery, format: ExportFormat) {
    const { client } = this.options;
    const request = ++this.exportRequest;
    const context = this.contextVersion;
    const isCurrent = () =>
      request === this.exportRequest &&
      context === this.contextVersion &&
      this.options.isCurrent(username);

    this.isExporting = true;
    this.actionMessage = `Preparing ${format.toUpperCase()} export...`;

    try {
      const toolingLimit =
        api === "tooling" ? ensureToolingLimit(soql, TOOLING_DEFAULT_LIMIT) : undefined;
      const runSoql = toolingLimit?.soql ?? soql;
      const first = await client.soqlRun({
        username,
        api,
        soql: runSoql,
        includeAllPages: false,
      });
      if (!isCurrent()) return;

      const canUseBulk = api === "rest" && !isAggregateQuery(soql);
      if (canUseBulk && first.totalSize > MAX_INTERACTIVE_ROWS) {
        this.actionMessage = "Large result detected. Switching to Bulk API export...";
        const started = await client.soqlBulkStart({ username, soql });
        if (!isCurrent()) return;
        const isComplete = await this.waitForBulkCsv(username, started.jobId, isCurrent);
        if (!isComplete || !isCurrent()) return;
        if (format === "csv") {
          // The browser saves straight from the response, so no size is too large.
          const url = await client.soqlBulkDownloadUrl(username, started.jobId);
          if (!isCurrent()) return;
          this.options.saveUrl(url, `${toFileStem(username)}.csv`);
          this.options.notify("Bulk CSV download started.");
        } else {
          const text = await client.soqlBulkResultText(
            username,
            started.jobId,
            MAX_JSON_SOURCE_BYTES,
          );
          if (!isCurrent()) return;
          if (text === null) {
            throw new Error(
              "The result is over 100 MB of CSV, too large to convert to JSON. Use Download CSV.",
            );
          }
          this.saveRecords(username, parseCsv(text, { parseScalars: true }), "json");
          this.options.notify("Bulk JSON export ready.");
        }
        this.actionMessage = undefined;
        return;
      }

      if (api === "tooling" && first.totalSize > MAX_INTERACTIVE_ROWS) {
        throw new Error(
          `Tooling export is capped at ${MAX_INTERACTIVE_ROWS} rows. Narrow the query or switch to REST.`,
        );
      }

      let records = first.records;
      if (api === "tooling" && !first.done) {
        this.actionMessage = toolingLimit?.applied
          ? `Tooling export is single-batch (${records.length} rows, LIMIT ${TOOLING_DEFAULT_LIMIT} applied).`
          : `Tooling export is single-batch (${records.length} rows). Add LIMIT to control batch size.`;
      } else if (!first.done && first.nextRecordsUrl) {
        const remainder = await client.soqlRun({
          username,
          api,
          soql: runSoql,
          includeAllPages: true,
          nextRecordsUrl: first.nextRecordsUrl,
        });
        if (!isCurrent()) return;
        records = first.records.concat(remainder.records);
      }

      this.saveRecords(username, records, format);
      if (!(api === "tooling" && !first.done)) {
        this.actionMessage = undefined;
        this.options.notify(`${format.toUpperCase()} export ready.`);
      }
    } catch (error) {
      if (!isCurrent()) return;
      this.actionMessage = error instanceof Error ? error.message : "Export failed.";
    } finally {
      if (isCurrent()) this.isExporting = false;
    }
  }

  /** Resolves to false once the export no longer applies to what is on screen. */
  private async waitForBulkCsv(
    username: string,
    jobId: string,
    isCurrent: () => boolean,
  ): Promise<boolean> {
    for (let attempt = 0; attempt < BULK_POLL_ATTEMPTS; attempt += 1) {
      if (!isCurrent()) return false;
      const status = await this.options.client.soqlBulkStatus({ username, jobId });
      const state = status.state.toLowerCase();
      if (state === "jobcomplete") {
        return true;
      }
      if (state.includes("failed") || state.includes("aborted")) {
        throw new Error(`Bulk export failed (${status.state}).`);
      }
      await new Promise((resolve) => setTimeout(resolve, BULK_POLL_INTERVAL_MS));
    }
    throw new Error("Bulk export timed out after 30 minutes.");
  }

  private saveRecords(username: string, records: Record<string, unknown>[], format: ExportFormat) {
    if (format === "csv") {
      this.options.saveFile(
        toCsv(records),
        `${toFileStem(username)}.csv`,
        "text/csv;charset=utf-8",
      );
      return;
    }
    this.options.saveFile(
      JSON.stringify(records, null, 2),
      `${toFileStem(username)}.json`,
      "application/json;charset=utf-8",
    );
  }
}

function toFileStem(username: string): string {
  return `soql-export-${username.replaceAll(/[^a-zA-Z0-9_-]/g, "-")}`;
}
