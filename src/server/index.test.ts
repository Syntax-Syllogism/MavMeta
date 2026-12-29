import { afterEach, describe, expect, it, vi } from "vitest";

const installAuthFileWriteGuard = vi.hoisted(() => vi.fn());

vi.mock("./app", () => ({
  createApp: () => ({
    listen: vi.fn().mockResolvedValue(undefined),
    server: { address: () => ({ port: 1 }) },
    log: { info: vi.fn(), error: vi.fn() },
  }),
}));
vi.mock("./startup-browser", () => ({ maybeOpenStaticBrowser: vi.fn() }));
vi.mock("./auth-file-write-guard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./auth-file-write-guard")>()),
  installAuthFileWriteGuard,
}));

describe("server entry", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("installs the auth-file write guard with the shared default when the mode is unset", async () => {
    vi.stubEnv("MAVMETA_AUTH_WRITE_GUARD_MODE", undefined);
    const { DEFAULT_AUTH_WRITE_GUARD_MODE } = await import("./auth-file-write-guard");

    await import("./index");

    expect(installAuthFileWriteGuard).toHaveBeenCalledWith({
      mode: DEFAULT_AUTH_WRITE_GUARD_MODE,
    });
  });
});
