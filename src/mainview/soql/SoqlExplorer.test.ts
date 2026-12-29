import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { OrgSummary } from "../../shared/org";
import SoqlExplorer from "./SoqlExplorer.svelte";
import { backendClient } from "../backend/backend-client";
import { clearOrgCaches } from "../org-caches";

vi.mock("../backend/backend-client", () => ({
  backendClient: {
    soqlDescribeGlobal: vi.fn(),
    soqlDescribeObject: vi.fn(),
    soqlValidate: vi.fn(),
    soqlRun: vi.fn(),
    soqlBulkStart: vi.fn(),
    soqlBulkStatus: vi.fn(),
    soqlBulkDownloadUrl: vi.fn(),
    soqlBulkResultText: vi.fn(),
  },
}));

const mockedClient = vi.mocked(backendClient);

const sandboxOrg: OrgSummary = {
  alias: "sandbox",
  username: "sandbox@example.com",
  environment: "sandbox",
  isDefault: true,
  authStatus: "connected",
};

const prodOrg: OrgSummary = {
  alias: "prod",
  username: "prod@example.com",
  environment: "production",
  isDefault: true,
  authStatus: "connected",
};

describe("SoqlExplorer", () => {
  async function selectSObject(value: string) {
    const input = screen.getByLabelText("SObject") as HTMLInputElement;
    await fireEvent.input(input, { target: { value } });
    await fireEvent.keyDown(input, { key: "Enter" });
  }

  function expectLastRunSoql(expected: string) {
    const request = mockedClient.soqlRun.mock.calls.at(-1)?.[0];
    expect(request).toBeDefined();
    expect(request?.soql.replace(/\s+/g, " ").trim()).toBe(expected);
    return request;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mockedClient.soqlDescribeGlobal.mockResolvedValue({
      sobjects: [{ apiName: "Account", label: "Account", custom: false, queryable: true }],
    });
    mockedClient.soqlDescribeObject.mockResolvedValue({
      sobject: "Account",
      fields: [
        {
          apiName: "Id",
          label: "Id",
          type: "id",
          nillable: false,
          filterable: true,
          sortable: true,
        },
        {
          apiName: "Name",
          label: "Name",
          type: "string",
          nillable: false,
          filterable: true,
          sortable: true,
        },
        {
          apiName: "Phone",
          label: "Phone",
          type: "phone",
          nillable: true,
          filterable: true,
          sortable: true,
        },
        {
          apiName: "Industry",
          label: "Industry",
          type: "picklist",
          nillable: true,
          filterable: true,
          sortable: true,
          picklistValues: ["Tech", "Finance"],
        },
      ],
    });
    mockedClient.soqlValidate.mockResolvedValue({ valid: true });
    mockedClient.soqlRun.mockResolvedValue({ records: [{ Id: "001" }], totalSize: 1, done: true });
    mockedClient.soqlBulkStart.mockResolvedValue({ jobId: "750xx000000001AAA" });
    mockedClient.soqlBulkStatus.mockResolvedValue({
      jobId: "750xx000000001AAA",
      state: "JobComplete",
    });
    mockedClient.soqlBulkDownloadUrl.mockResolvedValue("/api/soql/bulk/result?ticket=one-time");
    mockedClient.soqlBulkResultText.mockResolvedValue("Id,Name\n001,Acme\n");
  });

  it("does not auto-validate before object selection", async () => {
    render(SoqlExplorer, { activeOrg: sandboxOrg });
    await waitFor(() => expect(mockedClient.soqlDescribeGlobal).toHaveBeenCalled());
    expect(
      screen.getByRole("button", { name: "+ Add filter" }).getAttribute("disabled"),
    ).not.toBeNull();

    await vi.advanceTimersByTimeAsync(1300);
    expect(mockedClient.soqlValidate).not.toHaveBeenCalled();
  });

  it("loads fields and auto-runs preview for sandbox after selection", async () => {
    render(SoqlExplorer, { activeOrg: sandboxOrg });
    await waitFor(() => expect(mockedClient.soqlDescribeGlobal).toHaveBeenCalled());

    await selectSObject("Account");
    await waitFor(() => expect(mockedClient.soqlDescribeObject).toHaveBeenCalled());

    await vi.advanceTimersByTimeAsync(1300);
    await waitFor(() => expect(mockedClient.soqlValidate).toHaveBeenCalled());
    await waitFor(() => expect(mockedClient.soqlRun).toHaveBeenCalled());
  });

  it("keeps the API of an in-flight validation when the user switches to Tooling", async () => {
    let resolveValidate: (value: { valid: boolean }) => void = () => {};
    mockedClient.soqlValidate.mockImplementationOnce(
      () => new Promise((resolve) => (resolveValidate = resolve)),
    );
    render(SoqlExplorer, { activeOrg: sandboxOrg });
    await waitFor(() => expect(mockedClient.soqlDescribeGlobal).toHaveBeenCalled());

    await selectSObject("Account");
    await waitFor(() => expect(mockedClient.soqlDescribeObject).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(1300);
    await waitFor(() => expect(mockedClient.soqlValidate).toHaveBeenCalledTimes(1));
    expect(mockedClient.soqlValidate.mock.calls[0][0].api).toBe("rest");

    await fireEvent.click(screen.getByRole("button", { name: "Tooling" }));
    resolveValidate({ valid: true });
    await vi.advanceTimersByTimeAsync(0);

    // The stale REST validation must not trigger a preview on the Tooling API.
    expect(mockedClient.soqlRun.mock.calls.filter(([req]) => req.api === "tooling")).toEqual([]);
  });

  it("shows run preview button for production and does not auto-run", async () => {
    render(SoqlExplorer, { activeOrg: prodOrg });
    await waitFor(() => expect(mockedClient.soqlDescribeGlobal).toHaveBeenCalled());

    await selectSObject("Account");
    await vi.advanceTimersByTimeAsync(1300);

    await waitFor(() => expect(mockedClient.soqlValidate).toHaveBeenCalled());
    expect(mockedClient.soqlRun).not.toHaveBeenCalled();

    const runButton = screen.getByRole("button", { name: "Run preview" });
    await fireEvent.click(runButton);
    await waitFor(() => expect(mockedClient.soqlRun).toHaveBeenCalledTimes(1));
  });

  it("guards full interactive run for very large result sets", async () => {
    mockedClient.soqlRun.mockResolvedValueOnce({
      records: [{ Id: "001" }],
      totalSize: 15000,
      done: false,
      nextRecordsUrl: "/next",
    });
    render(SoqlExplorer, { activeOrg: sandboxOrg });
    await waitFor(() => expect(mockedClient.soqlDescribeGlobal).toHaveBeenCalled());
    await selectSObject("Account");

    await fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => {
      expect(screen.getByText(/Use CSV\/JSON export for large result sets/i)).toBeTruthy();
    });
  });

  it("uses one-way builder to raw mode with reset control", async () => {
    render(SoqlExplorer, { activeOrg: sandboxOrg });
    await waitFor(() => expect(mockedClient.soqlDescribeGlobal).toHaveBeenCalled());
    await selectSObject("Account");
    await waitFor(() => expect(mockedClient.soqlDescribeObject).toHaveBeenCalled());

    await fireEvent.click(screen.getByRole("button", { name: "Edit as raw SOQL" }));
    expect(screen.getByText("RAW")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reset to builder" })).toBeTruthy();

    await fireEvent.click(screen.getByRole("button", { name: "Reset to builder" }));
    expect(screen.getByRole("button", { name: "Edit as raw SOQL" })).toBeTruthy();
  });

  it("renders structured validation error with location", async () => {
    mockedClient.soqlValidate.mockResolvedValueOnce({
      valid: false,
      message: "MALFORMED_QUERY: unexpected token at line 1 at column 24",
    });
    render(SoqlExplorer, { activeOrg: sandboxOrg });
    await waitFor(() => expect(mockedClient.soqlDescribeGlobal).toHaveBeenCalled());
    await selectSObject("Account");
    await waitFor(() => expect(mockedClient.soqlDescribeObject).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(1300);
    await waitFor(() => expect(screen.getByText("Line 1, Column 24")).toBeTruthy());
    expect(screen.getByText(/MALFORMED_QUERY/)).toBeTruthy();
  });

  it("shows tooling-specific large-result guidance for interactive run", async () => {
    mockedClient.soqlRun.mockResolvedValueOnce({
      records: [{ Id: "001" }],
      totalSize: 15000,
      done: false,
      nextRecordsUrl: "/next",
    });
    render(SoqlExplorer, { activeOrg: sandboxOrg });
    await waitFor(() => expect(mockedClient.soqlDescribeGlobal).toHaveBeenCalled());
    await fireEvent.click(screen.getByRole("button", { name: "Tooling" }));
    await selectSObject("Account");
    await fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => {
      expect(screen.getByText(/Tooling query returned 15000 rows/i)).toBeTruthy();
    });
  });

  it("applies default LIMIT for tooling run when query has no limit", async () => {
    mockedClient.soqlRun.mockResolvedValueOnce({
      records: [{ Id: "001" }],
      totalSize: 1,
      done: true,
    });
    render(SoqlExplorer, { activeOrg: sandboxOrg });
    await waitFor(() => expect(mockedClient.soqlDescribeGlobal).toHaveBeenCalled());
    await fireEvent.click(screen.getByRole("button", { name: "Tooling" }));
    await selectSObject("Account");
    await fireEvent.click(screen.getByRole("button", { name: "Run" }));
    const request = expectLastRunSoql("SELECT Id FROM Account LIMIT 2000");
    expect(request).toEqual(expect.objectContaining({ api: "tooling" }));
  });

  it("builds filter/order/limit query from builder controls", async () => {
    render(SoqlExplorer, { activeOrg: sandboxOrg });
    await waitFor(() => expect(mockedClient.soqlDescribeGlobal).toHaveBeenCalled());
    await selectSObject("Account");
    await waitFor(() => expect(mockedClient.soqlDescribeObject).toHaveBeenCalled());

    await fireEvent.click(screen.getByRole("button", { name: "+ Add filter" }));
    await fireEvent.change(screen.getByLabelText("Filter field 1"), { target: { value: "Name" } });
    await fireEvent.change(screen.getByLabelText("Filter operator 1"), {
      target: { value: "LIKE" },
    });
    await fireEvent.input(screen.getByLabelText("Filter value 1"), { target: { value: "Acme%" } });
    await fireEvent.change(screen.getByLabelText("Order by field"), { target: { value: "Name" } });
    await fireEvent.change(screen.getByLabelText("Order direction"), { target: { value: "DESC" } });
    await fireEvent.input(screen.getByLabelText("Row limit"), { target: { value: "10" } });

    await fireEvent.click(screen.getByRole("button", { name: "Run" }));
    expectLastRunSoql("SELECT Id FROM Account WHERE Name LIKE 'Acme%' ORDER BY Name DESC LIMIT 10");
  });

  it("quotes phone filter values from builder", async () => {
    render(SoqlExplorer, { activeOrg: sandboxOrg });
    await waitFor(() => expect(mockedClient.soqlDescribeGlobal).toHaveBeenCalled());
    await selectSObject("Account");
    await waitFor(() => expect(mockedClient.soqlDescribeObject).toHaveBeenCalled());

    await fireEvent.click(screen.getByRole("button", { name: "+ Add filter" }));
    await fireEvent.change(screen.getByLabelText("Filter field 1"), { target: { value: "Phone" } });
    await fireEvent.change(screen.getByLabelText("Filter operator 1"), {
      target: { value: "LIKE" },
    });
    await fireEvent.input(screen.getByLabelText("Filter value 1"), { target: { value: "123" } });
    await fireEvent.click(screen.getByRole("button", { name: "Run" }));

    expectLastRunSoql("SELECT Id FROM Account WHERE Phone LIKE '123'");
  });

  it("builds picklist IN filters from multi-select values", async () => {
    render(SoqlExplorer, { activeOrg: sandboxOrg });
    await waitFor(() => expect(mockedClient.soqlDescribeGlobal).toHaveBeenCalled());
    await selectSObject("Account");
    await waitFor(() => expect(mockedClient.soqlDescribeObject).toHaveBeenCalled());

    await fireEvent.click(screen.getByRole("button", { name: "+ Add filter" }));
    await fireEvent.change(screen.getByLabelText("Filter field 1"), {
      target: { value: "Industry" },
    });
    await fireEvent.change(screen.getByLabelText("Filter operator 1"), { target: { value: "IN" } });

    const input = screen.getByLabelText("Filter value 1") as HTMLSelectElement;
    input.options[0].selected = true;
    input.options[1].selected = true;
    await fireEvent.change(input);

    await fireEvent.click(screen.getByRole("button", { name: "Run" }));
    expectLastRunSoql("SELECT Id FROM Account WHERE Industry IN ('Tech','Finance')");
  });

  it("clears filter state when sobject is cleared and refreshed", async () => {
    render(SoqlExplorer, { activeOrg: sandboxOrg });
    await waitFor(() => expect(mockedClient.soqlDescribeGlobal).toHaveBeenCalled());
    await selectSObject("Account");
    await waitFor(() => expect(mockedClient.soqlDescribeObject).toHaveBeenCalled());

    await fireEvent.click(screen.getByRole("button", { name: "+ Add filter" }));
    await fireEvent.change(screen.getByLabelText("Filter field 1"), { target: { value: "Phone" } });
    await fireEvent.input(screen.getByLabelText("Row limit"), { target: { value: "25" } });

    const input = screen.getByLabelText("SObject") as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "" } });
    expect(screen.queryByLabelText("Filter field 1")).toBeNull();

    await selectSObject("Account");
    await waitFor(() => {
      const rowLimit = screen.getByLabelText("Row limit") as HTMLInputElement;
      expect(rowLimit.value).toBe("");
    });
    expect(screen.queryByLabelText("Filter field 1")).toBeNull();
  });

  it("shows copy success message when clipboard write succeeds", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const originalAnimate = Element.prototype.animate;
    Object.defineProperty(Element.prototype, "animate", {
      value: vi.fn(() => ({
        cancel: vi.fn(),
        finished: Promise.resolve(),
        play: vi.fn(),
      })),
      configurable: true,
    });
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    try {
      render(SoqlExplorer, { activeOrg: sandboxOrg });
      await waitFor(() => expect(mockedClient.soqlDescribeGlobal).toHaveBeenCalled());
      await selectSObject("Account");
      await waitFor(() => expect(mockedClient.soqlDescribeObject).toHaveBeenCalled());

      await fireEvent.click(screen.getByRole("button", { name: "Copy" }));

      await waitFor(() => expect(writeText).toHaveBeenCalled());
      expect(screen.getByText("Query copied.")).toBeTruthy();
    } finally {
      Object.defineProperty(Element.prototype, "animate", {
        value: originalAnimate,
        configurable: true,
      });
    }
  });

  function deferred<T>() {
    let resolve: (value: T) => void = () => {};
    const promise = new Promise<T>((done) => (resolve = done));
    return { promise, resolve };
  }

  it("ignores a global describe that resolves after an org switch", async () => {
    const first = deferred<Awaited<ReturnType<typeof backendClient.soqlDescribeGlobal>>>();
    mockedClient.soqlDescribeGlobal.mockReturnValueOnce(first.promise).mockResolvedValue({
      sobjects: [{ apiName: "Contact", label: "Contact", custom: false, queryable: true }],
    });
    const view = render(SoqlExplorer, { activeOrg: sandboxOrg });
    await view.rerender({ activeOrg: prodOrg });
    await waitFor(() => expect(mockedClient.soqlDescribeGlobal).toHaveBeenCalledTimes(2));

    first.resolve({
      sobjects: [{ apiName: "Stale__c", label: "Stale", custom: true, queryable: true }],
    });
    await vi.advanceTimersByTimeAsync(0);
    await selectSObject("Stale__c");

    expect(mockedClient.soqlDescribeObject).not.toHaveBeenCalled();
  });

  it("drops a full query result that arrives after an org switch", async () => {
    const pending = deferred<Awaited<ReturnType<typeof backendClient.soqlRun>>>();
    const view = render(SoqlExplorer, { activeOrg: sandboxOrg });
    await waitFor(() => expect(mockedClient.soqlDescribeGlobal).toHaveBeenCalled());
    await selectSObject("Account");
    mockedClient.soqlRun.mockReturnValueOnce(pending.promise);
    await fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => expect(mockedClient.soqlRun).toHaveBeenCalled());

    await view.rerender({ activeOrg: prodOrg });
    pending.resolve({ records: [{ Id: "001STALE" }], totalSize: 1, done: true });
    await vi.advanceTimersByTimeAsync(0);

    expect(screen.queryByText("001STALE")).toBeNull();
  });

  it("does not download an export started against a previous org", async () => {
    const pending = deferred<Awaited<ReturnType<typeof backendClient.soqlRun>>>();
    // The success toast fades in, and jsdom has no Web Animations.
    const animation = { cancel: vi.fn(), finished: Promise.resolve(), play: vi.fn() };
    Object.defineProperty(Element.prototype, "animate", {
      value: vi.fn(() => animation),
      configurable: true,
    });
    const createObjectURL = vi.fn(() => "blob:export");
    const original = URL.createObjectURL;
    URL.createObjectURL = createObjectURL;
    try {
      const view = render(SoqlExplorer, { activeOrg: sandboxOrg });
      await waitFor(() => expect(mockedClient.soqlDescribeGlobal).toHaveBeenCalled());
      await selectSObject("Account");
      mockedClient.soqlRun.mockReturnValueOnce(pending.promise);
      await fireEvent.click(screen.getByRole("button", { name: /CSV/ }));

      await view.rerender({ activeOrg: prodOrg });
      pending.resolve({ records: [{ Id: "001STALE" }], totalSize: 1, done: true });
      await vi.advanceTimersByTimeAsync(0);

      expect(createObjectURL).not.toHaveBeenCalled();
    } finally {
      URL.createObjectURL = original;
    }
  });

  it("refreshes object and field lists bypassing the server cache", async () => {
    render(SoqlExplorer, { activeOrg: sandboxOrg });
    await waitFor(() => expect(mockedClient.soqlDescribeGlobal).toHaveBeenCalled());
    await selectSObject("Account");
    await waitFor(() => expect(mockedClient.soqlDescribeObject).toHaveBeenCalled());

    await fireEvent.click(screen.getByRole("button", { name: "Refresh object and field lists" }));

    await waitFor(() => expect(screen.getByText("Object and field lists refreshed.")).toBeTruthy());
    expect(mockedClient.soqlDescribeGlobal).toHaveBeenLastCalledWith(
      expect.objectContaining({ forceRefresh: true }),
    );
    // The forced object list drops the server's field describes too, so this re-read is fresh.
    expect(mockedClient.soqlDescribeObject).toHaveBeenCalledTimes(2);
  });

  const twoObjects = {
    sobjects: ["Account", "Contact"].map((apiName) => ({
      apiName,
      label: apiName,
      custom: false,
      queryable: true,
    })),
  };
  type Describe = Awaited<ReturnType<typeof backendClient.soqlDescribeObject>>;

  async function openAccount() {
    mockedClient.soqlDescribeGlobal.mockResolvedValue(twoObjects);
    const view = render(SoqlExplorer, { activeOrg: sandboxOrg });
    await waitFor(() => expect(mockedClient.soqlDescribeGlobal).toHaveBeenCalled());
    await selectSObject("Account");
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.getAllByText("Phone").length).toBeGreaterThan(0);
    return view;
  }

  it("offers no fields of the previous object while the next one loads or after it fails", async () => {
    await openAccount();
    let fail: (error: Error) => void = () => {};
    mockedClient.soqlDescribeObject.mockReturnValueOnce(
      new Promise<Describe>((_, reject) => (fail = reject)),
    );

    await selectSObject("Contact");
    expect(screen.queryByText("Phone")).toBeNull();

    fail(new Error("describe failed"));
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.queryByText("Phone")).toBeNull();
    expect(screen.getAllByText(/describe failed/).length).toBeGreaterThan(0);
  });

  it.each(["full query", "export"])(
    "discards a pending %s when the API is switched",
    async (kind) => {
      const pending = deferred<Awaited<ReturnType<typeof backendClient.soqlRun>>>();
      // The success toast fades in, and jsdom has no Web Animations.
      const animation = { cancel: vi.fn(), finished: Promise.resolve(), play: vi.fn() };
      Object.defineProperty(Element.prototype, "animate", {
        value: vi.fn(() => animation),
        configurable: true,
      });
      const createObjectURL = vi.fn(() => "blob:export");
      const original = URL.createObjectURL;
      URL.createObjectURL = createObjectURL;
      try {
        await openAccount();
        mockedClient.soqlRun.mockReturnValueOnce(pending.promise);
        await fireEvent.click(
          screen.getByRole("button", { name: kind === "export" ? /CSV/ : "Run" }),
        );

        await fireEvent.click(screen.getByRole("button", { name: /Tooling/ }));
        pending.resolve({ records: [{ Id: "001STALE" }], totalSize: 1, done: true });
        await vi.advanceTimersByTimeAsync(0);

        expect(screen.queryByText("001STALE")).toBeNull();
        expect(createObjectURL).not.toHaveBeenCalled();
      } finally {
        URL.createObjectURL = original;
      }
    },
  );

  it("reloads the field list when the org is invalidated", async () => {
    await openAccount();
    mockedClient.soqlDescribeObject.mockResolvedValue({
      sobject: "Account",
      fields: [
        {
          apiName: "Id",
          label: "Id",
          type: "id",
          nillable: false,
          filterable: true,
          sortable: true,
        },
      ],
    });

    clearOrgCaches(sandboxOrg.username);
    await vi.advanceTimersByTimeAsync(0);

    expect(screen.queryByText("Phone")).toBeNull();
  });

  it.each(["stays pending", "fails"])(
    "drops a field describe predating invalidation while the object reload %s",
    async (reload) => {
      render(SoqlExplorer, { activeOrg: sandboxOrg });
      await vi.advanceTimersByTimeAsync(0);
      const describe = await mockedClient.soqlDescribeObject({
        username: sandboxOrg.username,
        api: "rest",
        sobject: "Account",
      });
      let resolve!: (value: typeof describe) => void;
      mockedClient.soqlDescribeObject.mockReturnValueOnce(new Promise((done) => (resolve = done)));
      await selectSObject("Account");
      mockedClient.soqlDescribeGlobal.mockReturnValueOnce(
        reload === "fails" ? Promise.reject(new Error("describe failed")) : new Promise(() => {}),
      );

      clearOrgCaches(sandboxOrg.username);
      resolve(describe);
      await vi.advanceTimersByTimeAsync(0);

      expect(screen.queryByText("Phone")).toBeNull();
    },
  );

  async function exportLargeResult(button: "Download CSV" | "Download JSON") {
    mockedClient.soqlRun.mockResolvedValue({ records: [], totalSize: 20_000, done: false });
    // The success toast fades in, and jsdom has no Web Animations.
    const animation = { cancel: vi.fn(), finished: Promise.resolve(), play: vi.fn() };
    Object.defineProperty(Element.prototype, "animate", {
      value: vi.fn(() => animation),
      configurable: true,
    });
    const createObjectURL = vi.fn(() => "blob:export");
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = vi.fn();
    const clicked: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push(this.getAttribute("href") ?? "");
    });
    render(SoqlExplorer, { activeOrg: sandboxOrg });
    await vi.advanceTimersByTimeAsync(0);
    await selectSObject("Account");
    await vi.advanceTimersByTimeAsync(1300);
    await fireEvent.click(screen.getByRole("button", { name: button }));
    await vi.advanceTimersByTimeAsync(0);
    return { createObjectURL, clicked };
  }

  it("hands a bulk CSV to the browser without reading it", async () => {
    const { createObjectURL, clicked } = await exportLargeResult("Download CSV");

    await waitFor(() => expect(clicked).toEqual(["/api/soql/bulk/result?ticket=one-time"]));
    expect(mockedClient.soqlBulkResultText).not.toHaveBeenCalled();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("refuses to convert more than 100 MB of CSV to JSON", async () => {
    mockedClient.soqlBulkResultText.mockResolvedValue(null);

    const { clicked } = await exportLargeResult("Download JSON");

    await waitFor(() => expect(screen.getByText(/Use Download CSV/)).toBeTruthy());
    expect(mockedClient.soqlBulkResultText).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      100 * 1024 * 1024,
    );
    expect(clicked).toEqual([]);
  });
});
