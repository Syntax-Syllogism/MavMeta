import { fireEvent, render, screen, waitFor, within } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import App from "./App.svelte";
import { backendClient } from "./backend/backend-client";
import { clearOrgCaches } from "./org-caches";
import { unresolvedDeploys } from "./deploy/unresolved-deploys";
import type { OrgListResponse, OrgSummary } from "../shared/org";

const connectedOrg: OrgSummary = {
  alias: "my-org",
  username: "user@example.com",
  orgId: "00D123456789012345",
  instanceUrl: "https://instance-url.com",
  loginUrl: "https://login-url.com",
  environment: "production",
  isDefault: true,
  authStatus: "connected",
};

const sandboxOrg: OrgSummary = {
  alias: "sandbox-org",
  username: "sandbox@example.com",
  orgId: "00D123456789012346",
  instanceUrl: "https://sandbox-instance-url.com",
  loginUrl: "https://sandbox-login-url.com",
  environment: "sandbox",
  isDefault: false,
  authStatus: "expired",
};

const defaultOrgList: OrgListResponse = {
  orgs: [connectedOrg, sandboxOrg],
  activeOrg: connectedOrg,
};

vi.mock("./backend/backend-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./backend/backend-client")>()),
  backendClient: {
    listOrgs: vi.fn(),
    openOrg: vi.fn(),
    setActiveOrg: vi.fn(),
    refreshOrgStatus: vi.fn(),
    deleteScratchOrg: vi.fn(),
    logoutOrg: vi.fn(),
    setAlias: vi.fn(),
    authOrg: vi.fn(),
    reauthOrg: vi.fn(),
    listMetadataTypes: vi.fn(),
    listMetadataComponents: vi.fn(),
    getComponentSource: vi.fn(),
    getCrossOrgDiff: vi.fn(),
    startDestructiveDeploy: vi.fn(),
    getDestructiveDeployStatus: vi.fn(),
    cancelDestructiveDeploy: vi.fn(),
    executeRestRequest: vi.fn(),
    soqlDescribeGlobal: vi.fn(),
    soqlDescribeObject: vi.fn(),
    soqlValidate: vi.fn(),
    soqlRun: vi.fn(),
    listObjects: vi.fn(),
    listObjectsPage: vi.fn(),
    listObjectChildren: vi.fn(),
    listFieldAccess: vi.fn(),
    listLwcBundles: vi.fn(),
    getLwcBundle: vi.fn(),
    deployLwcBundle: vi.fn(),
    getDeployJobStatus: vi.fn(),
    cancelDeployJob: vi.fn(),
  },
}));

const mockedBackendClient = vi.mocked(backendClient);

describe("App Smoke Tests", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useRealTimers();
    window.localStorage.clear();
    unresolvedDeploys.set([]);
    mockedBackendClient.listOrgs.mockResolvedValue(defaultOrgList);
    mockedBackendClient.openOrg.mockResolvedValue({
      message: "Org opened successfully",
    });
    mockedBackendClient.setActiveOrg.mockResolvedValue({
      message: "Active org set successfully",
    });
    mockedBackendClient.listMetadataTypes.mockResolvedValue({
      target: { username: connectedOrg.username },
      types: [
        {
          xmlName: "ApexClass",
          label: "Apex Class",
          directoryName: "classes",
          childXmlNames: [],
          inFolder: false,
          metaFile: false,
        },
      ],
      apiVersion: "58.0",
    });
    mockedBackendClient.listMetadataComponents.mockResolvedValue({
      target: { username: connectedOrg.username },
      metadataType: "ApexClass",
      components: [
        {
          fullName: "AccountController",
          type: "ApexClass",
          fileName: "classes/AccountController.cls",
          lastModifiedByName: "Ada Admin",
          lastModifiedDate: "2026-05-01T00:00:00.000Z",
          raw: { fullName: "AccountController" },
        },
      ],
      apiVersion: "58.0",
      errors: [],
    });
    mockedBackendClient.startDestructiveDeploy.mockResolvedValue({
      operationId: "op-1",
    });
    mockedBackendClient.listObjects.mockResolvedValue({
      target: { username: connectedOrg.username },
      objects: [],
    });
    mockedBackendClient.listObjectsPage.mockResolvedValue({
      target: { username: connectedOrg.username },
      objects: [],
      nextCursor: undefined,
    });
    mockedBackendClient.listObjectChildren.mockResolvedValue({
      target: { username: connectedOrg.username },
      objectApiName: "Account",
      children: {},
      errors: [],
    });
    mockedBackendClient.listFieldAccess.mockResolvedValue({
      rows: [],
      stats: {
        totalActiveUsersWithAccess: 0,
        profileGrants: 0,
        permissionSetGrants: 0,
        permissionSetGroupGrants: 0,
        mutedUsers: 0,
      },
      warnings: [],
    });
    mockedBackendClient.listLwcBundles.mockResolvedValue({
      bundles: [],
    });
    mockedBackendClient.soqlDescribeGlobal.mockResolvedValue({ sobjects: [] });
    mockedBackendClient.soqlDescribeObject.mockResolvedValue({ sobject: "Account", fields: [] });
    mockedBackendClient.soqlValidate.mockResolvedValue({ valid: true });
    mockedBackendClient.soqlRun.mockResolvedValue({ records: [], totalSize: 0, done: true });
    mockedBackendClient.getDestructiveDeployStatus.mockResolvedValue({
      operationId: "op-1",
      status: "succeeded",
      percentComplete: 100,
      message: "Succeeded",
      deployState: "Succeeded",
      componentsProcessed: 1,
      componentsTotal: 1,
      result: {
        target: { username: connectedOrg.username },
        mode: "validate",
        environment: "production",
        success: true,
        state: "Succeeded",
        message: "Validation completed successfully.",
        skipped: [],
        failed: [],
        rawResult: { status: "Succeeded" },
      },
    });
  });

  it("renders org list and allows opening an org", async () => {
    render(App);
    const orgLink = await screen.findByRole("button", { name: "my-org" });
    await fireEvent.click(orgLink);
    expect(mockedBackendClient.openOrg).toHaveBeenCalledWith({
      username: "user@example.com",
    });
  });

  it("shows busy state while backend actions are pending", async () => {
    let resolveOpenOrg: (value: { message: string }) => void = () => {};
    mockedBackendClient.openOrg.mockReturnValue(
      new Promise((resolve) => {
        resolveOpenOrg = resolve;
      }),
    );

    const { container } = render(App);
    await screen.findByRole("button", { name: "my-org" });
    await fireEvent.click(screen.getAllByText("Open Org")[0]);

    expect(container.firstElementChild?.classList.contains("busy")).toBe(true);
    expect(screen.getByRole("progressbar")).toBeTruthy();

    resolveOpenOrg({ message: "Org opened successfully" });
    await waitFor(() => {
      expect(container.firstElementChild?.classList.contains("busy")).toBe(false);
    });
  });

  it("retries a transient status failure during destructive validation", async () => {
    mockedBackendClient.getDestructiveDeployStatus.mockRejectedValueOnce(
      new Error("Network error"),
    );
    vi.useFakeTimers();
    try {
      render(App);

      // 1. Load Metadata Types
      await screen.findByRole("button", { name: "my-org" });
      await fireEvent.click(screen.getByRole("button", { name: "Metadata Explorer" }));

      const apexClassRow = await screen.findByRole("button", { name: /Apex Class/i });
      await fireEvent.click(apexClassRow);

      // 2. List and Stage Component
      const stageButton = await screen.findByRole("button", { name: "Stage" });
      await fireEvent.click(stageButton);

      // 3. Open Cart and Navigate Wizard
      await fireEvent.click(screen.getByRole("button", { name: /Metadata Cart/ }));
      await screen.findByRole("dialog", { name: "Metadata cart workflow" });

      await fireEvent.click(screen.getByRole("button", { name: "Next" })); // To Actions
      await fireEvent.click(screen.getByRole("button", { name: /Delete from org/ }));
      await fireEvent.click(screen.getByRole("button", { name: "Next" })); // To Confirm

      // 4. Run Validation
      await fireEvent.click(screen.getByRole("button", { name: "Run Validate" }));
      await vi.advanceTimersByTimeAsync(3200);
      expect(screen.getAllByText(/Deploy status unavailable\. Retrying/).length).toBeGreaterThan(0);
      await vi.advanceTimersByTimeAsync(3000);
      expect(mockedBackendClient.getDestructiveDeployStatus.mock.calls).toEqual([
        [{ operationId: "op-1" }],
        [{ operationId: "op-1" }],
      ]);

      await waitFor(() => {
        expect(mockedBackendClient.startDestructiveDeploy).toHaveBeenCalledWith({
          target: { username: connectedOrg.username },
          mode: "validate",
          components: [{ metadataType: "ApexClass", fullName: "AccountController" }],
        });
      });

      await screen.findByRole("heading", { name: "Success" });
    } finally {
      vi.useRealTimers();
    }
  }, 15000);

  it("shows an unknown deploy outcome and still allows cancelling it", async () => {
    mockedBackendClient.getDestructiveDeployStatus.mockResolvedValueOnce({
      operationId: "op-1",
      status: "unknown",
      percentComplete: 40,
      message: "Deploy status is unknown (job 0Afxx0000000001).",
      result: {
        target: { username: connectedOrg.username },
        mode: "validate",
        environment: "production",
        success: false,
        state: "Unknown",
        message: "Deploy status is unknown (job 0Afxx0000000001).",
        skipped: [],
        failed: [],
        rawResult: { id: "0Afxx0000000001" },
      },
    });
    mockedBackendClient.cancelDestructiveDeploy.mockResolvedValue({
      operationId: "op-1",
      canceled: true,
      message: "Deploy cancel request sent.",
    });
    vi.useFakeTimers();
    try {
      render(App);
      await screen.findByRole("button", { name: "my-org" });
      await fireEvent.click(screen.getByRole("button", { name: "Metadata Explorer" }));
      await fireEvent.click(await screen.findByRole("button", { name: /Apex Class/i }));
      await fireEvent.click(await screen.findByRole("button", { name: "Stage" }));
      await fireEvent.click(screen.getByRole("button", { name: /Metadata Cart/ }));
      await screen.findByRole("dialog", { name: "Metadata cart workflow" });
      await fireEvent.click(screen.getByRole("button", { name: "Next" }));
      await fireEvent.click(screen.getByRole("button", { name: /Delete from org/ }));
      await fireEvent.click(screen.getByRole("button", { name: "Next" }));
      await fireEvent.click(screen.getByRole("button", { name: "Run Validate" }));
      await vi.advanceTimersByTimeAsync(3200);

      await screen.findByRole("heading", { name: "Status unknown" });
      await fireEvent.click(screen.getByRole("button", { name: "Request Cancel" }));

      expect(mockedBackendClient.cancelDestructiveDeploy).toHaveBeenCalledWith({
        operationId: "op-1",
      });
      expect(mockedBackendClient.getDestructiveDeployStatus).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  }, 15000);

  it("prompts before clearing cart on org switch", async () => {
    render(App);

    // Stage something first
    await screen.findByRole("button", { name: "my-org" });
    await fireEvent.click(screen.getByRole("button", { name: "Metadata Explorer" }));
    await fireEvent.click(await screen.findByRole("button", { name: /Apex Class/i }));
    await fireEvent.click(await screen.findByRole("button", { name: "Stage" }));

    // Switch Org
    const switcher = screen.getByLabelText("Switch Org");
    await fireEvent.change(switcher, { target: { value: "sandbox@example.com" } });

    const alert = await screen.findByRole("dialog", { name: "Confirm org switch" });
    expect(within(alert).getByText(/Switching active org will empty your cart/)).toBeTruthy();

    await fireEvent.click(within(alert).getByRole("button", { name: "Clear Cart & Switch" }));
    await waitFor(() => {
      expect(mockedBackendClient.setActiveOrg).toHaveBeenCalledWith({
        username: "sandbox@example.com",
      });
    });
  });

  const sandboxTypes = {
    target: { username: sandboxOrg.username },
    types: [
      {
        xmlName: "CustomObject",
        label: "Custom Object",
        directoryName: "objects",
        childXmlNames: [],
        inFolder: false,
        metaFile: false,
      },
    ],
    apiVersion: "58.0",
  };

  async function switchToSandbox() {
    mockedBackendClient.listOrgs.mockResolvedValueOnce({
      ...defaultOrgList,
      activeOrg: sandboxOrg,
    });
    await fireEvent.change(screen.getByLabelText("Switch Org"), {
      target: { value: sandboxOrg.username },
    });
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLSelectElement>("Switch Org").value).toBe(
        sandboxOrg.username,
      );
      expect(screen.getByLabelText<HTMLSelectElement>("Switch Org").disabled).toBe(false);
    });
  }

  it("drops pending metadata discovery after switching orgs", async () => {
    const pending =
      Promise.withResolvers<Awaited<ReturnType<typeof backendClient.listMetadataTypes>>>();
    const types = await mockedBackendClient.listMetadataTypes({
      target: { username: connectedOrg.username },
    });
    mockedBackendClient.listMetadataTypes.mockReturnValueOnce(pending.promise);
    mockedBackendClient.listMetadataTypes.mockResolvedValueOnce(sandboxTypes);
    render(App);
    await screen.findByRole("button", { name: "my-org" });
    await fireEvent.click(screen.getByRole("button", { name: "Metadata Explorer" }));
    await screen.findByText("Discovering metadata types");

    await switchToSandbox();
    await screen.findByText("Custom Object");
    pending.resolve(types);
    await pending.promise;
    expect(screen.queryByText("Apex Class")).toBeNull();
    expect(screen.getByText("Custom Object")).toBeTruthy();
  });

  it("discovers metadata types for the new org when switching on the metadata tool", async () => {
    render(App);
    await screen.findByRole("button", { name: "my-org" });
    await fireEvent.click(screen.getByRole("button", { name: "Metadata Explorer" }));
    await screen.findByText("Apex Class");
    mockedBackendClient.listMetadataTypes.mockResolvedValueOnce(sandboxTypes);

    await switchToSandbox();

    await screen.findByText("Custom Object");
    expect(screen.queryByText("Ready to discover")).toBeNull();
    expect(mockedBackendClient.listMetadataTypes).toHaveBeenLastCalledWith(
      expect.objectContaining({ target: { username: sandboxOrg.username } }),
    );
  });

  it("shows metadata type load errors and recovers on Retry", async () => {
    mockedBackendClient.listMetadataTypes.mockRejectedValueOnce(
      new Error("No authorization information found for user@example.com"),
    );

    const { container } = render(App);
    await screen.findByRole("button", { name: "my-org" });
    await fireEvent.click(screen.getByRole("button", { name: "Metadata Explorer" }));

    const leftPanel = container.querySelector(".metadata-left") as HTMLElement;
    const alert = await within(leftPanel).findByRole("alert");
    expect(
      within(alert).getByText("No authorization information found for user@example.com"),
    ).toBeTruthy();
    expect(within(leftPanel).queryByText("No metadata types returned")).toBeNull();

    await fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await within(leftPanel).findByText("Apex Class");
    expect(within(leftPanel).queryByRole("alert")).toBeNull();
    expect(mockedBackendClient.listMetadataTypes).toHaveBeenCalledTimes(2);
    expect(mockedBackendClient.listMetadataTypes).toHaveBeenLastCalledWith(
      expect.objectContaining({ target: { username: connectedOrg.username }, forceRefresh: true }),
    );
  });

  it("preserves selected foldered type and component explorer when a type refresh fails, then recovers on Retry", async () => {
    const folderedTypesResponse = {
      target: { username: connectedOrg.username },
      types: [
        {
          xmlName: "Report",
          label: "Report",
          directoryName: "reports",
          childXmlNames: [],
          inFolder: true,
          metaFile: false,
        },
      ],
      apiVersion: "58.0",
    };
    const reportComponentsResponse = {
      target: { username: connectedOrg.username },
      metadataType: "Report",
      components: [
        {
          fullName: "Sales/Pipeline",
          type: "Report",
          folder: "Sales",
          lastModifiedByName: "Admin",
          lastModifiedDate: "2026-01-01T00:00:00.000Z",
        },
      ],
      errors: [],
    };
    mockedBackendClient.listMetadataTypes.mockResolvedValueOnce(folderedTypesResponse);
    mockedBackendClient.listMetadataComponents.mockResolvedValue(reportComponentsResponse);

    const { container } = render(App);
    await screen.findByRole("button", { name: "my-org" });
    await fireEvent.click(screen.getByRole("button", { name: "Metadata Explorer" }));

    const leftPanel = container.querySelector(".metadata-left") as HTMLElement;
    const rightPanel = container.querySelector(".component-explorer") as HTMLElement;

    await fireEvent.click(await within(leftPanel).findByRole("button", { name: /Report/i }));
    await within(rightPanel).findByRole("tree", { name: "Metadata components" });
    expect(within(rightPanel).getByRole("button", { name: /Sales\s+1/i })).toBeTruthy();

    // Fail a forced type refresh while Report and its components are selected.
    mockedBackendClient.listMetadataTypes.mockRejectedValueOnce(
      new Error("Refresh failed: connection reset"),
    );
    await fireEvent.click(within(leftPanel).getByRole("button", { name: "Refresh" }));

    const alert = await within(leftPanel).findByRole("alert");
    expect(within(alert).getByText("Refresh failed: connection reset")).toBeTruthy();
    expect(within(leftPanel).queryByText("No metadata types returned")).toBeNull();

    // Component explorer stays grouped and its Refresh still resolves the Report type.
    expect(within(rightPanel).getByRole("tree", { name: "Metadata components" })).toBeTruthy();
    expect(within(rightPanel).queryByRole("table", { name: "Metadata components" })).toBeNull();
    expect(within(rightPanel).getByRole("button", { name: /Sales\s+1/i })).toBeTruthy();

    await fireEvent.click(within(rightPanel).getByRole("button", { name: "Refresh" }));
    await waitFor(() => {
      expect(mockedBackendClient.listMetadataComponents).toHaveBeenLastCalledWith(
        expect.objectContaining({
          target: { username: connectedOrg.username },
          metadataType: "Report",
          forceRefresh: true,
        }),
      );
    });
    expect(mockedBackendClient.listMetadataComponents).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("Select a metadata type before listing components.")).toBeNull();

    // Retry succeeds and clears the error while keeping the grouped component view.
    mockedBackendClient.listMetadataTypes.mockResolvedValueOnce(folderedTypesResponse);
    await fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await within(leftPanel).findByRole("button", { name: /Report/i });
    expect(within(leftPanel).queryByRole("alert")).toBeNull();
    expect(within(rightPanel).getByRole("tree", { name: "Metadata components" })).toBeTruthy();
    expect(mockedBackendClient.listMetadataTypes).toHaveBeenLastCalledWith(
      expect.objectContaining({ target: { username: connectedOrg.username }, forceRefresh: true }),
    );
  });

  it("drops a pending component listing after switching orgs", async () => {
    const pending =
      Promise.withResolvers<Awaited<ReturnType<typeof backendClient.listMetadataComponents>>>();
    const listing = await mockedBackendClient.listMetadataComponents({
      target: { username: connectedOrg.username },
      metadataType: "ApexClass",
    });
    mockedBackendClient.listMetadataComponents.mockReturnValueOnce(pending.promise);
    render(App);
    await screen.findByRole("button", { name: "my-org" });
    await fireEvent.click(screen.getByRole("button", { name: "Metadata Explorer" }));
    await fireEvent.click(await screen.findByRole("button", { name: /Apex Class/i }));

    await switchToSandbox();
    pending.resolve(listing);
    await pending.promise;
    expect(screen.queryByText("AccountController")).toBeNull();
    expect(screen.queryByRole("button", { name: "Stage" })).toBeNull();
  });

  it("drops pending component source after switching orgs", async () => {
    const pending =
      Promise.withResolvers<Awaited<ReturnType<typeof backendClient.getComponentSource>>>();
    mockedBackendClient.getComponentSource.mockReturnValueOnce(pending.promise);
    render(App);
    await screen.findByRole("button", { name: "my-org" });
    await fireEvent.click(screen.getByRole("button", { name: "Metadata Explorer" }));
    await fireEvent.click(await screen.findByRole("button", { name: /Apex Class/i }));

    const details = (await screen.findByText("View Source")).closest("details")!;
    details.open = true;
    await fireEvent(details, new Event("toggle"));
    await screen.findByText("Loading component source...");
    await switchToSandbox();
    pending.resolve({
      target: { username: connectedOrg.username },
      metadataType: "ApexClass",
      fullName: "AccountController",
      source: "source from previous org",
    });
    await pending.promise;
    expect(screen.queryByText("source from previous org")).toBeNull();
    expect(screen.queryByText("Loading component source...")).toBeNull();
  });

  it("keeps a storage failure on screen after a saved list is deleted", async () => {
    const key = "rogueforce.savedMetadataShoppingLists.v1";
    window.localStorage.setItem(
      key,
      JSON.stringify({
        version: 1,
        lists: ["Saved classes", "Other classes"].map((name) => ({
          id: name,
          name,
          createdAt: "2026-05-19T00:00:00.000Z",
          updatedAt: "2026-05-19T00:00:00.000Z",
          items: [{ metadataType: "ApexClass", fullName: "AccountController" }],
        })),
      }),
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    try {
      render(App);
      await screen.findByRole("button", { name: "my-org" });
      await fireEvent.click(screen.getByRole("button", { name: /Metadata Cart/ }));
      const [deleteFirst] = await screen.findAllByRole("button", { name: "Delete" });
      await fireEvent.click(deleteFirst!);

      await screen.findByText(/Could not save your saved lists/);
      expect(screen.queryByText(/Deleted saved list/)).toBeNull();
    } finally {
      confirm.mockRestore();
      setItem.mockRestore();
      warn.mockRestore();
    }
  });

  it("does not stage saved-list items after switching orgs during validation", async () => {
    window.localStorage.setItem(
      "rogueforce.savedMetadataShoppingLists.v1",
      JSON.stringify({
        version: 1,
        lists: [
          {
            id: "saved-1",
            name: "Saved classes",
            createdAt: "2026-05-19T00:00:00.000Z",
            updatedAt: "2026-05-19T00:00:00.000Z",
            items: [{ metadataType: "ApexClass", fullName: "AccountController" }],
          },
        ],
      }),
    );
    const pending =
      Promise.withResolvers<Awaited<ReturnType<typeof backendClient.listMetadataComponents>>>();
    const listing = await mockedBackendClient.listMetadataComponents({
      target: { username: connectedOrg.username },
      metadataType: "ApexClass",
    });
    mockedBackendClient.listMetadataComponents.mockReturnValueOnce(pending.promise);
    render(App);
    await screen.findByRole("button", { name: "my-org" });
    await fireEvent.click(screen.getByRole("button", { name: /Metadata Cart/ }));
    await fireEvent.click(await screen.findByRole("button", { name: "Load into cart" }));

    await switchToSandbox();
    pending.resolve(listing);
    await pending.promise;
    expect(screen.queryByText(/Loaded 1 items/)).toBeNull();
    expect(screen.queryByText("AccountController")).toBeNull();
    const staged = JSON.parse(
      window.localStorage.getItem("mavmeta:staged-items") ?? "[]",
    ) as unknown[];
    expect(staged).toEqual([]);
  });

  it("drops comparison results after the source org changes", async () => {
    const targetOrg = { ...sandboxOrg, authStatus: "connected" } as const;
    const orgList = { ...defaultOrgList, orgs: [connectedOrg, targetOrg] };
    mockedBackendClient.listOrgs.mockResolvedValue(orgList);
    const pending =
      Promise.withResolvers<Awaited<ReturnType<typeof backendClient.getCrossOrgDiff>>>();
    mockedBackendClient.getCrossOrgDiff.mockReturnValueOnce(pending.promise);
    render(App);
    await screen.findByRole("button", { name: "my-org" });
    await fireEvent.click(screen.getByRole("button", { name: "Metadata Explorer" }));
    await fireEvent.click(await screen.findByRole("button", { name: /Apex Class/i }));
    await fireEvent.click(await screen.findByRole("button", { name: "Stage" }));
    await fireEvent.click(screen.getByRole("button", { name: /Metadata Cart/ }));
    await fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await fireEvent.click(screen.getByRole("button", { name: /Compare with org/ }));
    await fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await fireEvent.click(screen.getByRole("button", { name: "Run Compare" }));
    expect(mockedBackendClient.getCrossOrgDiff).toHaveBeenCalledOnce();

    mockedBackendClient.listOrgs.mockResolvedValueOnce({ ...orgList, activeOrg: targetOrg });
    await fireEvent.change(screen.getByLabelText("Switch Org"), {
      target: { value: targetOrg.username },
    });
    const alert = await screen.findByRole("dialog", { name: "Confirm org switch" });
    await fireEvent.click(within(alert).getByRole("button", { name: "Clear Cart & Switch" }));
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLSelectElement>("Switch Org").disabled).toBe(false),
    );

    pending.resolve({
      source: { username: connectedOrg.username },
      target: { username: targetOrg.username },
      results: [{ metadataType: "ApexClass", fullName: "StaleCompareResult", state: "Same" }],
    });
    await pending.promise;
    expect(screen.queryByText("StaleCompareResult")).toBeNull();
    expect(screen.queryByText(/Compare complete/)).toBeNull();
  });

  it("renders icon rail navigation with accessible labels", async () => {
    render(App);

    await screen.findByRole("img", {
      name: (name) => name.includes("MavMeta") && name.includes("Admin Workbench"),
    });
    expect(screen.getByRole("button", { name: "Environment Explorer" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Metadata Explorer" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Object Explorer" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "LWC Editor" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "REST Explorer" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "SOQL Explorer" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Toggle color theme" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Settings (coming soon)" }).getAttribute("aria-disabled"),
    ).toBe("true");
    expect(screen.getByText("Admin Workbench")).toBeTruthy();
  });

  it("toggles theme class from the rail toggle button", async () => {
    const { container } = render(App);
    await screen.findByRole("button", { name: "Toggle color theme" });
    expect(container.firstElementChild?.classList.contains("light-theme")).toBe(false);

    await fireEvent.click(screen.getByRole("button", { name: "Toggle color theme" }));
    expect(container.firstElementChild?.classList.contains("light-theme")).toBe(true);
  });

  it("clears skipped saved-list summary when clearing cart", async () => {
    window.localStorage.setItem(
      "mavmeta.savedMetadataShoppingLists.v1",
      JSON.stringify({
        version: 1,
        lists: [
          {
            id: "saved-1",
            name: "Missing-only list",
            createdAt: "2026-05-19T00:00:00.000Z",
            updatedAt: "2026-05-19T00:00:00.000Z",
            items: [{ metadataType: "ApexClass", fullName: "MissingClass" }],
          },
        ],
      }),
    );

    render(App);
    await screen.findByRole("button", { name: "my-org" });
    await fireEvent.click(screen.getByRole("button", { name: /Metadata Cart/ }));
    await screen.findByRole("dialog", { name: "Metadata cart workflow" });
    await fireEvent.click(screen.getByRole("button", { name: "Load into cart" }));

    await screen.findByText("View 1 skipped components");
    await fireEvent.click(screen.getByRole("button", { name: "Clear All" }));
    await waitFor(() => {
      expect(screen.queryByText("View 1 skipped components")).toBeNull();
    });
  });

  it("reuses cached metadata types when revisiting metadata tool", async () => {
    render(App);
    await screen.findByRole("button", { name: "my-org" });

    await fireEvent.click(screen.getByRole("button", { name: "Metadata Explorer" }));
    await screen.findByText("Apex Class");
    await fireEvent.click(screen.getByRole("button", { name: "Environment Explorer" }));
    await fireEvent.click(screen.getByRole("button", { name: "Metadata Explorer" }));
    await screen.findByText("Apex Class");

    expect(mockedBackendClient.listMetadataTypes).toHaveBeenCalledTimes(1);
  });

  it("reuses cached object list when revisiting object tool", async () => {
    render(App);
    await screen.findByRole("button", { name: "my-org" });

    await fireEvent.click(screen.getByRole("button", { name: "Object Explorer" }));
    await screen.findByText(/No objects found/i);
    await fireEvent.click(screen.getByRole("button", { name: "Environment Explorer" }));
    await fireEvent.click(screen.getByRole("button", { name: "Object Explorer" }));
    await screen.findByText(/No objects found/i);

    expect(mockedBackendClient.listObjectsPage).toHaveBeenCalledTimes(1);
  });

  it("reuses cached lwc bundle list when revisiting lwc tool", async () => {
    render(App);
    await screen.findByRole("button", { name: "my-org" });

    await fireEvent.click(screen.getByRole("button", { name: "LWC Editor" }));
    await screen.findByText(/no lwc bundles found/i);
    await fireEvent.click(screen.getByRole("button", { name: "Environment Explorer" }));
    await fireEvent.click(screen.getByRole("button", { name: "LWC Editor" }));
    await screen.findByText(/no lwc bundles found/i);

    expect(mockedBackendClient.listLwcBundles).toHaveBeenCalledTimes(1);
  });

  describe("validated deploys and cache invalidation", () => {
    const apexClass = (fullName: string) => ({
      fullName,
      type: "ApexClass",
      fileName: `classes/${fullName}.cls`,
      raw: { fullName },
    });

    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      // Module-level caches outlive the earlier tests in this file.
      clearOrgCaches(connectedOrg.username);
      mockedBackendClient.listMetadataComponents.mockResolvedValue({
        target: { username: connectedOrg.username },
        metadataType: "ApexClass",
        components: [apexClass("AccountController"), apexClass("ContactController")],
        apiVersion: "58.0",
        errors: [],
      });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
    const deployButton = () => screen.queryByRole("button", { name: "Deploy" });

    async function openApexClasses() {
      await click("Metadata Explorer");
      await fireEvent.click(await screen.findByRole("button", { name: /Apex Class/i }));
      await screen.findAllByRole("button", { name: "Stage" });
    }

    /** Stages the first listed component and validates deleting it, leaving the cart open. */
    async function validateOneItem() {
      await openApexClasses();
      await fireEvent.click(screen.getAllByRole("button", { name: "Stage" })[0]);
      await click(/Metadata Cart/);
      await click("Next");
      await click(/Delete from org/);
      await click("Next");
      await click("Run Validate");
      await vi.advanceTimersByTimeAsync(3200);
      await screen.findByRole("button", { name: "Deploy" });
    }

    const closeCart = () => click("Close");

    it("keeps a validation usable while the cart is unchanged", async () => {
      render(App);
      await screen.findByRole("button", { name: "my-org" });
      await validateOneItem();

      await closeCart();
      await click(/Metadata Cart/);

      expect(deployButton()).not.toBeNull();
    });

    it("discards a validation when an item is added to the cart", async () => {
      render(App);
      await screen.findByRole("button", { name: "my-org" });
      await validateOneItem();
      await closeCart();

      await click("Stage");
      await click(/Metadata Cart/);

      expect(deployButton()).toBeNull();
      expect(screen.queryByRole("heading", { name: "Success" })).toBeNull();
    });

    it("discards a validation when the validated item is removed and re-added", async () => {
      render(App);
      await screen.findByRole("button", { name: "my-org" });
      await validateOneItem();
      await closeCart();

      await click("Unstage");
      await fireEvent.click(screen.getAllByRole("button", { name: "Stage" })[0]);
      await click(/Metadata Cart/);

      expect(deployButton()).toBeNull();
    });

    it("discards a validation when the active org changes", async () => {
      render(App);
      await screen.findByRole("button", { name: "my-org" });
      await validateOneItem();
      await closeCart();

      await fireEvent.change(screen.getByLabelText("Switch Org"), {
        target: { value: sandboxOrg.username },
      });
      mockedBackendClient.listOrgs.mockResolvedValueOnce({
        ...defaultOrgList,
        activeOrg: sandboxOrg,
      });
      await click("Clear Cart & Switch");
      await waitFor(() => {
        expect(screen.getByLabelText<HTMLSelectElement>("Switch Org").value).toBe(
          sandboxOrg.username,
        );
      });
      await click(/Metadata Cart/);

      expect(deployButton()).toBeNull();
      expect(screen.queryByRole("heading", { name: "Success" })).toBeNull();
    });

    it("keeps every cart item after a failed deploy", async () => {
      const sandboxActive = { ...connectedOrg, environment: "sandbox" as const };
      mockedBackendClient.listOrgs.mockResolvedValue({
        orgs: [sandboxActive, sandboxOrg],
        activeOrg: sandboxActive,
      });
      render(App);
      await screen.findByRole("button", { name: "my-org" });
      await openApexClasses();
      for (const button of screen.getAllByRole("button", { name: "Stage" })) {
        await fireEvent.click(button);
      }
      await click(/Metadata Cart/);
      await click("Next");
      await click(/Delete from org/);
      await click("Next");
      await click("Run Validate");
      await vi.advanceTimersByTimeAsync(3200);
      await screen.findByRole("button", { name: "Deploy" });

      mockedBackendClient.getDestructiveDeployStatus.mockResolvedValueOnce({
        operationId: "op-1",
        status: "failed",
        percentComplete: 100,
        message: "Deploy failed.",
        result: {
          target: { username: connectedOrg.username },
          mode: "deploy",
          environment: "sandbox",
          success: false,
          state: "Failed",
          message: "Deploy failed.",
          skipped: [],
          failed: [{ metadataType: "ApexClass", fullName: "AccountController", problem: "In use" }],
          rawResult: {},
        },
      });
      await click("Deploy");
      await click("Run Delete");
      await vi.advanceTimersByTimeAsync(3200);

      await waitFor(() => expect(screen.getAllByText("Deploy failed.").length).toBeGreaterThan(0));
      expect(document.querySelector(".cart-count")?.textContent).toBe("2");
    });

    async function visit(tool: string, emptyText: RegExp) {
      await click(tool);
      await screen.findByText(emptyText);
    }

    it.each(["Reauthorize", "Refresh Status"])(
      "drops cached object lists after %s",
      async (action) => {
        mockedBackendClient.reauthOrg.mockResolvedValue({ org: connectedOrg, message: "Done" });
        mockedBackendClient.refreshOrgStatus.mockResolvedValue({
          org: connectedOrg,
          message: "Done",
        });
        render(App);
        await screen.findByRole("button", { name: "my-org" });
        await visit("Object Explorer", /No objects found/i);
        await click("Environment Explorer");

        const menu = screen.getByLabelText("Actions for my-org").closest("details")!;
        await fireEvent.click(within(menu).getByRole("button", { name: action }));
        await waitFor(() => expect(mockedBackendClient.listOrgs).toHaveBeenCalledTimes(2));
        await visit("Object Explorer", /No objects found/i);

        expect(mockedBackendClient.listObjectsPage).toHaveBeenCalledTimes(2);
      },
    );

    it("drops cached object and LWC lists after a deploy", async () => {
      render(App);
      await screen.findByRole("button", { name: "my-org" });
      await visit("Object Explorer", /No objects found/i);
      await visit("LWC Editor", /no lwc bundles found/i);
      await validateOneItem();
      expect(mockedBackendClient.listObjectsPage).toHaveBeenCalledTimes(1);

      await click("Deploy");
      await fireEvent.input(screen.getByPlaceholderText("my-org"), {
        target: { value: "my-org" },
      });
      await click("Run Delete");
      await vi.advanceTimersByTimeAsync(3200);
      await closeCart();
      await visit("Object Explorer", /No objects found/i);
      await visit("LWC Editor", /no lwc bundles found/i);

      expect(mockedBackendClient.listObjectsPage).toHaveBeenCalledTimes(2);
      expect(mockedBackendClient.listLwcBundles).toHaveBeenCalledTimes(2);
    });

    function unknownStatus(jobId: string) {
      const message = `Deploy status is unknown (job ${jobId}).`;
      return {
        operationId: "op-1",
        status: "unknown" as const,
        percentComplete: 40,
        message,
        result: {
          target: { username: connectedOrg.username },
          mode: "validate" as const,
          environment: "production" as const,
          success: false,
          state: "Unknown" as const,
          message,
          skipped: [],
          failed: [],
          rawResult: { id: jobId },
        },
      };
    }

    async function runUnknownValidation(jobId: string) {
      mockedBackendClient.getDestructiveDeployStatus.mockResolvedValueOnce(unknownStatus(jobId));
      await click("Next");
      await click(/Delete from org/);
      await click("Next");
      await click("Run Validate");
      await vi.advanceTimersByTimeAsync(3200);
      await screen.findByRole("heading", { name: "Status unknown" });
    }

    const unresolved = () => screen.getByRole("region", { name: "Unresolved deploys" });

    it("keeps unknown deploys reachable after finishing, switching org and deploying again", async () => {
      mockedBackendClient.getDeployJobStatus.mockResolvedValue({
        jobId: "0Afxx0000000001",
        state: "Succeeded",
        done: true,
        success: true,
        message: "Succeeded",
      });
      mockedBackendClient.cancelDeployJob.mockResolvedValue({
        jobId: "0Afxx0000000002",
        canceled: true,
        message: "Deploy cancel request sent.",
      });
      render(App);
      await screen.findByRole("button", { name: "my-org" });
      await openApexClasses();
      await fireEvent.click(screen.getAllByRole("button", { name: "Stage" })[0]);
      await click(/Metadata Cart/);
      await runUnknownValidation("0Afxx0000000001");
      await click("Finish & Close");
      expect(within(unresolved()).getByText(/job 0Afxx0000000001$/)).toBeTruthy();

      // A second operation must not replace the first one's identity.
      await click("Stage");
      await click(/Metadata Cart/);
      await runUnknownValidation("0Afxx0000000002");
      await click("Finish & Close");

      await fireEvent.change(screen.getByLabelText("Switch Org"), {
        target: { value: sandboxOrg.username },
      });
      const confirm = screen.queryByRole("button", { name: "Clear Cart & Switch" });
      if (confirm) await fireEvent.click(confirm);
      await waitFor(() => expect(mockedBackendClient.setActiveOrg).toHaveBeenCalled());

      const entries = within(unresolved());
      await fireEvent.click(entries.getAllByRole("button", { name: "Cancel deploy" })[1]);
      expect(mockedBackendClient.cancelDeployJob).toHaveBeenCalledWith({
        orgUsername: connectedOrg.username,
        jobId: "0Afxx0000000002",
      });
      await fireEvent.click(entries.getAllByRole("button", { name: "Check status" })[0]);
      expect(mockedBackendClient.getDeployJobStatus).toHaveBeenCalledWith({
        orgUsername: connectedOrg.username,
        jobId: "0Afxx0000000001",
      });
      await fireEvent.click(await entries.findByRole("button", { name: "Dismiss" }));
      expect(entries.queryByText(/job 0Afxx0000000001$/)).toBeNull();
      expect(entries.getByText(/job 0Afxx0000000002$/)).toBeTruthy();
    });

    it("reloads a mounted tool when a deploy settles after the cart is closed", async () => {
      const page = (...names: string[]) => ({
        target: { username: connectedOrg.username },
        objects: names.map((apiName) => ({
          apiName,
          label: apiName,
          objectType: "custom" as const,
        })),
        nextCursor: undefined,
      });
      mockedBackendClient.listObjectsPage
        .mockResolvedValueOnce(page("Doomed__c"))
        .mockResolvedValue(page("Kept__c"));
      render(App);
      await screen.findByRole("button", { name: "my-org" });
      await validateOneItem();

      await click("Deploy");
      await fireEvent.input(screen.getByPlaceholderText("my-org"), {
        target: { value: "my-org" },
      });
      await click("Run Delete");
      await closeCart();
      await click("Object Explorer");
      await screen.findByRole("button", { name: /Doomed__c/ });

      await vi.advanceTimersByTimeAsync(3200);

      await screen.findByRole("button", { name: /Kept__c/ });
      expect(screen.queryByRole("button", { name: /Doomed__c/ })).toBeNull();
    });
  });
});
