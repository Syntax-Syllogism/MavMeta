import { beforeEach, describe, expect, it, vi } from "vitest";

describe("backendClient session token bootstrap", () => {
  beforeEach(() => {
    vi.resetModules();
    document.head.innerHTML = "";
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it("does not throw on module import when session meta tag is missing", async () => {
    await expect(import("./backend-client")).resolves.toBeDefined();
  });

  it("throws a clear error when an API call is made without session meta tag", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => ({}),
    });
    vi.stubGlobal("fetch", fetchMock);
    const { backendClient } = await import("./backend-client");

    await expect(backendClient.listOrgs()).rejects.toThrow(
      'Missing required session token meta tag "MavMeta-session".',
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/session",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("bootstraps session token from backend and uses it for API calls", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ token: "bootstrapped-session-token" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ orgs: [] }),
      });
    vi.stubGlobal("fetch", fetchMock);
    const { backendClient } = await import("./backend-client");

    await expect(backendClient.listOrgs()).resolves.toEqual({ orgs: [] });
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/orgs",
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({
          "x-mavmeta-session": "bootstrapped-session-token",
        }),
      }),
    );
  });
});

describe("backendClient bulk results", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
    document.head.innerHTML = '<meta name="MavMeta-session" content="token">';
  });

  /** A body that produces one chunk per read and never ends. */
  function endlessBody() {
    const pull = vi.fn((controller: ReadableStreamDefaultController<Uint8Array>) => {
      controller.enqueue(new TextEncoder().encode("0123456789"));
    });
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ pull, cancel }, { highWaterMark: 0 });
    return { body, pull, cancel };
  }

  it("cancels the transfer as soon as the body passes the byte limit", async () => {
    const { body, pull, cancel } = endlessBody();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body)));
    const { backendClient } = await import("./backend-client");

    await expect(backendClient.soqlBulkResultText("user", "job", 25)).resolves.toBeNull();

    expect(cancel).toHaveBeenCalled();
    expect(pull).toHaveBeenCalledTimes(3);
  });

  it("joins a body within the limit, including a character split across chunks", async () => {
    const bytes = new TextEncoder().encode("Name\né\n");
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 6));
        controller.enqueue(bytes.slice(6));
        controller.close();
      },
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body)));
    const { backendClient } = await import("./backend-client");

    await expect(backendClient.soqlBulkResultText("user", "job", bytes.length)).resolves.toBe(
      "Name\né\n",
    );
  });

  it("builds a download link from a one-time ticket without fetching the result", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ ticket: "one-time" }));
    vi.stubGlobal("fetch", fetchMock);
    const { backendClient } = await import("./backend-client");

    await expect(backendClient.soqlBulkDownloadUrl("user", "job")).resolves.toBe(
      "/api/soql/bulk/result?ticket=one-time",
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/soql/bulk/result/ticket",
      expect.objectContaining({ method: "POST" }),
    );
  });
});
