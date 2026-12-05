import { describe, expect, it, vi } from "vitest";
import { requestSalesforce } from "./salesforce-request";

describe("requestSalesforce", () => {
  it("refreshes and retries exactly once on a 401 with the new token and the same deadline", async () => {
    const session = {
      instanceUrl: "https://test.salesforce.com",
      accessToken: "expired",
      refreshAuth: vi.fn(async () => {
        session.accessToken = "renewed";
      }),
    };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }));

    const response = await requestSalesforce(session, "/services/data", fetcher);

    expect(response.status).toBe(401);
    expect(session.refreshAuth).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0][1]?.headers).toMatchObject({ Authorization: "Bearer expired" });
    expect(fetcher.mock.calls[1][1]?.headers).toMatchObject({ Authorization: "Bearer renewed" });
    expect(fetcher.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
    expect(fetcher.mock.calls[1][1]?.signal).toBe(fetcher.mock.calls[0][1]?.signal);
  });

  it("rejects a non-string header before sending", async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(
      requestSalesforce(
        { instanceUrl: "https://test.salesforce.com", accessToken: "token" },
        "/services/data",
        fetcher,
        { headers: { Accept: 7 as unknown as string } },
      ),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
