import { afterEach, describe, expect, it, vi } from "vitest";

import {
  BULK_POLL_ATTEMPTS,
  BULK_POLL_INTERVAL_MS,
  ensureToolingLimit,
  MAX_INTERACTIVE_ROWS,
  SoqlRunner,
  type SoqlQuery,
} from "./soql-runner.svelte";

const username = "user@example.com";
const rest: SoqlQuery = { username, api: "rest", soql: "SELECT Id FROM Account" };
const tooling: SoqlQuery = { username, api: "tooling", soql: "SELECT Id FROM ApexClass" };

const page = (totalSize: number, extra: Record<string, unknown> = {}) => ({
  records: [{ Id: "001" }],
  totalSize,
  done: true,
  ...extra,
});

function setup() {
  const client = {
    soqlValidate: vi.fn().mockResolvedValue({ valid: true }),
    soqlRun: vi.fn().mockResolvedValue(page(1)),
    soqlBulkStart: vi.fn().mockResolvedValue({ jobId: "750" }),
    soqlBulkStatus: vi.fn().mockResolvedValue({ jobId: "750", state: "JobComplete" }),
    soqlBulkDownloadUrl: vi.fn().mockResolvedValue("/ticket-url"),
    soqlBulkResultText: vi.fn().mockResolvedValue("Id\n001\n"),
  };
  const state = { current: true, production: false };
  const saveFile = vi.fn();
  const saveUrl = vi.fn();
  const notify = vi.fn();
  const runner = new SoqlRunner({
    client,
    isCurrent: () => state.current,
    isProduction: () => state.production,
    saveFile,
    saveUrl,
    notify,
  });
  return { client, state, runner, saveFile, saveUrl, notify };
}

function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise((done) => (resolve = done));
  return { promise, resolve };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("SoqlRunner bulk threshold", () => {
  it("builds the file in the browser at the row limit", async () => {
    const { runner, client, saveFile } = setup();
    client.soqlRun.mockResolvedValue(page(MAX_INTERACTIVE_ROWS));

    await runner.exportData(rest, "csv");

    expect(client.soqlBulkStart).not.toHaveBeenCalled();
    expect(saveFile).toHaveBeenCalledWith(
      expect.stringContaining("001"),
      "soql-export-user-example-com.csv",
      "text/csv;charset=utf-8",
    );
  });

  it("switches a REST export to the Bulk API one row above it", async () => {
    const { runner, client, saveUrl, saveFile } = setup();
    client.soqlRun.mockResolvedValue(page(MAX_INTERACTIVE_ROWS + 1));

    await runner.exportData(rest, "csv");

    expect(client.soqlBulkStart).toHaveBeenCalledWith({ username, soql: rest.soql });
    expect(saveUrl).toHaveBeenCalledWith("/ticket-url", "soql-export-user-example-com.csv");
    expect(saveFile).not.toHaveBeenCalled();
    expect(runner.isExporting).toBe(false);
    expect(runner.actionMessage).toBeUndefined();
  });

  it("does not use the Bulk API for an aggregate query", async () => {
    const { runner, client } = setup();
    client.soqlRun.mockResolvedValue(page(MAX_INTERACTIVE_ROWS + 1));

    await runner.exportData({ ...rest, soql: "SELECT COUNT(Id) FROM Account" }, "csv");

    expect(client.soqlBulkStart).not.toHaveBeenCalled();
  });

  it("does not render a full query above the limit", async () => {
    const { runner, client } = setup();
    client.soqlRun.mockResolvedValue(page(MAX_INTERACTIVE_ROWS + 1));

    await runner.runFullQuery(rest);

    expect(runner.fullRows).toEqual([]);
    expect(runner.tooLargeInteractive).toBe(true);
  });
});

describe("SoqlRunner tooling limits", () => {
  it("adds a LIMIT only when there is none, before any FOR clause", () => {
    expect(ensureToolingLimit("SELECT Id FROM A", 5).soql).toBe("SELECT Id FROM A LIMIT 5");
    expect(ensureToolingLimit("SELECT Id FROM A FOR VIEW", 5).soql).toBe(
      "SELECT Id FROM A LIMIT 5 FOR VIEW",
    );
    expect(ensureToolingLimit("SELECT Id FROM A limit 1", 5)).toEqual({
      soql: "SELECT Id FROM A limit 1",
      applied: false,
    });
  });

  it("runs a tooling query with the default LIMIT and says so", async () => {
    const { runner, client } = setup();

    await runner.runFullQuery(tooling);

    expect(client.soqlRun).toHaveBeenCalledWith({
      username,
      api: "tooling",
      soql: `${tooling.soql} LIMIT 2000`,
      includeAllPages: false,
    });
    expect(runner.actionMessage).toBe("Loaded 1 records (Tooling LIMIT 2000 applied).");
  });

  it("does not page a partial tooling batch", async () => {
    const { runner, client, saveFile, notify } = setup();
    client.soqlRun.mockResolvedValue(page(3, { done: false, nextRecordsUrl: "/next" }));

    await runner.exportData(tooling, "json");

    expect(client.soqlRun).toHaveBeenCalledTimes(1);
    expect(saveFile).toHaveBeenCalledTimes(1);
    expect(notify).not.toHaveBeenCalled();
    expect(runner.actionMessage).toBe(
      "Tooling export is single-batch (1 rows, LIMIT 2000 applied).",
    );
  });

  it("refuses a tooling export above the row limit", async () => {
    const { runner, client, saveFile } = setup();
    client.soqlRun.mockResolvedValue(page(MAX_INTERACTIVE_ROWS + 1));

    await runner.exportData(tooling, "csv");

    expect(client.soqlBulkStart).not.toHaveBeenCalled();
    expect(saveFile).not.toHaveBeenCalled();
    expect(runner.actionMessage).toContain("Tooling export is capped at 10000 rows.");
  });
});

describe("SoqlRunner bulk wait", () => {
  async function startBulkExport() {
    vi.useFakeTimers();
    const context = setup();
    context.client.soqlRun.mockResolvedValue(page(MAX_INTERACTIVE_ROWS + 1));
    context.client.soqlBulkStatus.mockResolvedValue({ jobId: "750", state: "InProgress" });
    const done = context.runner.exportData(rest, "csv");
    await vi.advanceTimersByTimeAsync(0);
    return { ...context, done };
  }

  it(`times out after ${BULK_POLL_ATTEMPTS} attempts`, async () => {
    const { runner, client, done } = await startBulkExport();

    await vi.advanceTimersByTimeAsync(BULK_POLL_ATTEMPTS * BULK_POLL_INTERVAL_MS);
    await done;

    expect(BULK_POLL_ATTEMPTS).toBe(900);
    expect(client.soqlBulkStatus).toHaveBeenCalledTimes(900);
    expect(runner.actionMessage).toBe("Bulk export timed out after 30 minutes.");
    expect(runner.isExporting).toBe(false);
  });

  it("stops polling once the export no longer applies", async () => {
    const { client, state, saveUrl, done } = await startBulkExport();

    state.current = false;
    await vi.advanceTimersByTimeAsync(BULK_POLL_INTERVAL_MS);
    await done;

    expect(client.soqlBulkStatus).toHaveBeenCalledTimes(1);
    expect(saveUrl).not.toHaveBeenCalled();
  });

  it("reports a failed job", async () => {
    const { runner, client } = setup();
    client.soqlRun.mockResolvedValue(page(MAX_INTERACTIVE_ROWS + 1));
    client.soqlBulkStatus.mockResolvedValue({ jobId: "750", state: "Failed" });

    await runner.exportData(rest, "json");

    expect(runner.actionMessage).toBe("Bulk export failed (Failed).");
  });

  it("reports a result too large to convert to JSON", async () => {
    const { runner, client, saveFile } = setup();
    client.soqlRun.mockResolvedValue(page(MAX_INTERACTIVE_ROWS + 1));
    client.soqlBulkResultText.mockResolvedValue(null);

    await runner.exportData(rest, "json");

    expect(client.soqlBulkResultText).toHaveBeenCalledWith(username, "750", 104857600);
    expect(saveFile).not.toHaveBeenCalled();
    expect(runner.actionMessage).toContain("over 100 MB of CSV");
  });
});

describe("SoqlRunner request ordering", () => {
  it("keeps the newer preview when an older validation settles late", async () => {
    const { runner, client } = setup();
    const slow = deferred();
    client.soqlValidate.mockReturnValueOnce(slow.promise);

    const older = runner.validateAndMaybePreview(rest);
    await runner.runPreview(rest);
    slow.resolve({ valid: false, message: "stale" });
    await older;

    expect(runner.validation).toBe("Valid");
    expect(runner.previewRows).toEqual([{ Id: "001" }]);
  });

  it("does not start a preview when validation settles after the context went stale", async () => {
    const { runner, client, state } = setup();
    const slow = deferred();
    client.soqlValidate.mockReturnValueOnce(slow.promise);

    const pending = runner.validateAndMaybePreview(rest);
    state.current = false;
    slow.resolve({ valid: true });
    await pending;

    expect(client.soqlRun).not.toHaveBeenCalled();
    expect(runner.validation).toBeUndefined();
  });

  it.each([
    ["an automatic", (runner: SoqlRunner) => runner.validateAndMaybePreview(rest)],
    ["a requested", (runner: SoqlRunner) => runner.runPreview(rest)],
  ])("drops %s preview that settles after the context went stale", async (_, start) => {
    const { runner, client, state } = setup();
    const slow = deferred();
    client.soqlRun.mockReturnValueOnce(slow.promise);

    const pending = start(runner);
    await vi.waitFor(() => expect(client.soqlRun).toHaveBeenCalled());
    state.current = false;
    slow.resolve(page(1));
    await pending;

    expect(runner.previewRows).toEqual([]);
    expect(runner.actionMessage).toBeUndefined();
  });

  it("drops a full query that was in flight when the context was reset", async () => {
    const { runner, client } = setup();
    const slow = deferred();
    client.soqlRun.mockReturnValueOnce(slow.promise);

    const pending = runner.runFullQuery(rest);
    runner.reset();
    slow.resolve(page(1));
    await pending;

    expect(runner.fullRows).toEqual([]);
    expect(runner.actionMessage).toBeUndefined();
    expect(runner.isRunningFull).toBe(false);
  });

  it("validates the same text again only after a reset", async () => {
    const { runner, client } = setup();

    await runner.validateAndMaybePreview(rest);
    await runner.validateAndMaybePreview(rest);
    expect(client.soqlValidate).toHaveBeenCalledTimes(1);

    runner.reset();
    await runner.validateAndMaybePreview(rest);
    expect(client.soqlValidate).toHaveBeenCalledTimes(2);
  });

  it("validates without running on a production org", async () => {
    const { runner, client, state } = setup();
    state.production = true;

    await runner.validateAndMaybePreview(rest);

    expect(runner.validation).toBe("Valid");
    expect(client.soqlRun).not.toHaveBeenCalled();
  });
});
