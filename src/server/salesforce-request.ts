import type { Connection } from "@salesforce/core";
import { ApiError } from "./api-error";
import { assertSalesforceHost } from "./salesforce-host";

export type SalesforceSession = {
  instanceUrl: string;
  accessToken?: Connection["accessToken"];
  refreshAuth?(): Promise<void>;
};

export async function requestSalesforce(
  connection: SalesforceSession,
  path: string,
  fetcher: typeof fetch,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
  timeoutMs = 15_000,
): Promise<Response> {
  const headers = { ...init.headers };
  for (const [name, value] of Object.entries(headers)) {
    if (typeof value !== "string") {
      throw new ApiError(400, "INVALID_REQUEST", 'Field "headers" values must be strings.');
    }
    if (name.toLowerCase() === "authorization") delete headers[name];
  }

  const signal = AbortSignal.timeout(timeoutMs);
  const send = () => {
    assertSalesforceHost(connection.instanceUrl);
    const url = new URL(path, connection.instanceUrl);
    if (url.origin !== new URL(connection.instanceUrl).origin) {
      throw new ApiError(400, "INVALID_PATH", "Request must stay on the Salesforce instance.");
    }
    if (!connection.accessToken?.trim()) {
      throw new ApiError(401, "INVALID_SESSION", "Salesforce access token is missing.");
    }
    return fetcher(url.href, {
      ...init,
      headers: { ...headers, Authorization: `Bearer ${connection.accessToken}` },
      redirect: "error",
      signal,
    });
  };

  const response = await send();
  if (response.status !== 401 || !connection.refreshAuth) return response;

  await response.body?.cancel();
  signal.throwIfAborted();

  // The SDK refresh method has no AbortSignal parameter.
  const refresh = connection.refreshAuth();
  const onAbort = Promise.withResolvers<never>();
  const rejectOnAbort = () => onAbort.reject(signal.reason);
  signal.addEventListener("abort", rejectOnAbort, { once: true });
  try {
    await Promise.race([refresh, onAbort.promise]);
  } finally {
    signal.removeEventListener("abort", rejectOnAbort);
  }
  signal.throwIfAborted();
  return send();
}
