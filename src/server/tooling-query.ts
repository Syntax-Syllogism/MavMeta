import { ApiError } from "./api-error";
import { requestSalesforce, type SalesforceSession } from "./salesforce-request";

export type ToolingQueryResponse = {
  records: Array<Record<string, unknown>>;
  totalSize: number;
  done: boolean;
  nextRecordsUrl?: string;
};

export type ToolingQueryConnection = SalesforceSession & {
  getApiVersion(): string;
};

export async function runToolingQuery(
  connection: ToolingQueryConnection,
  soql: string,
  fetcher: typeof fetch,
  timeoutMs = 15_000,
): Promise<ToolingQueryResponse> {
  const encoded = encodeURIComponent(soql);
  const version = connection.getApiVersion();
  try {
    const response = await requestSalesforce(
      connection,
      `/services/data/v${version}/tooling/query/?q=${encoded}`,
      fetcher,
      { method: "GET", headers: { Accept: "application/json" } },
      timeoutMs,
    );
    if (!response.ok) {
      throw new Error(await readFetchError(response));
    }
    return (await response.json()) as ToolingQueryResponse;
  } catch (error) {
    if (isAbortError(error)) {
      throw new ApiError(504, "TOOLING_QUERY_TIMEOUT", "Tooling query took too long.");
    }
    throw error;
  }
}

function isAbortError(error: unknown): boolean {
  return (
    error instanceof DOMException && (error.name === "AbortError" || error.name === "TimeoutError")
  );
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
