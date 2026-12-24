import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { OrgSummary } from "../../shared/org";
import ObjectExplorer from "./ObjectExplorer.svelte";
import { objectChildrenCache, objectListCache } from "./object-explorer-cache";
import { clearOrgCaches } from "../org-caches";
import { backendClient } from "../backend/backend-client";

vi.mock("../backend/backend-client", () => ({
  backendClient: {
    listObjectsPage: vi.fn(),
    listObjectChildren: vi.fn(),
    getComponentSource: vi.fn(),
    listFieldAccess: vi.fn(),
  },
}));

const mockedBackendClient = vi.mocked(backendClient);

describe("ObjectExplorer row actions", () => {
  const activeOrg: OrgSummary = {
    alias: "dev",
    username: "dev@example.com",
    instanceUrl: "https://example.my.salesforce.com",
    environment: "sandbox",
    isDefault: true,
    authStatus: "connected",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    objectListCache.clear();
    objectChildrenCache.clear();
    mockedBackendClient.listObjectsPage.mockResolvedValue({
      target: { username: activeOrg.username },
      objects: [{ apiName: "Account", label: "Account", objectType: "standard" }],
      nextCursor: undefined,
    });
    mockedBackendClient.listObjectChildren.mockResolvedValue({
      target: { username: activeOrg.username },
      objectApiName: "Account",
      children: {
        CustomField: [
          {
            fullName: "Account.Custom_Tier__c",
            childApiName: "Custom_Tier__c",
            parentObject: "Account",
            metadataType: "CustomField",
          },
          {
            fullName: "Account.Industry",
            childApiName: "Industry",
            parentObject: "Account",
            metadataType: "CustomField",
          },
        ],
      },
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
  });

  it("renders a row menu for each field, allows staging standard fields, and opens access modal", async () => {
    render(ObjectExplorer, {
      activeOrg,
      onIsChildStaged: () => false,
      onToggleStagedChild: vi.fn(),
      onToggleAllStagedChildren: vi.fn(),
    });

    const accountRow = await screen.findByRole("button", { name: /^Account Account$/ });
    await fireEvent.click(accountRow);
    await screen.findByRole("button", { name: "Custom_Tier__c" });

    const actionMenus = document.querySelectorAll("details.action-menu");
    expect(actionMenus.length).toBe(2);

    const actionSummaries = document.querySelectorAll("details.action-menu summary");
    await fireEvent.click(actionSummaries[1] as HTMLElement);
    const standardRowMenu = actionSummaries[1]?.parentElement as HTMLDetailsElement;
    expect(standardRowMenu.open).toBe(true);

    await fireEvent.mouseDown(document.body);
    await waitFor(() => {
      expect(standardRowMenu.open).toBe(false);
    });

    await fireEvent.click(actionSummaries[1] as HTMLElement);

    const standardFieldActionSummary = screen.getByLabelText("Actions for Account.Industry");
    const standardFieldMenu = standardFieldActionSummary.closest("details.action-menu");
    const standardFieldStageButton = standardFieldMenu?.querySelector("button[title]");
    expect(standardFieldStageButton).toBeTruthy();
    expect(standardFieldStageButton?.getAttribute("title")).toBe(
      "Stage this field in the metadata cart",
    );
    expect(standardFieldStageButton?.hasAttribute("disabled")).toBe(false);

    await fireEvent.click(screen.getAllByRole("button", { name: "Who Has Access?" })[1]);
    await waitFor(() => {
      expect(screen.getByRole("dialog", { name: "Who Has Access: Account.Industry" })).toBeTruthy();
    });
    expect(mockedBackendClient.listFieldAccess).toHaveBeenCalledWith(
      {
        target: { username: activeOrg.username },
        sobjectType: "Account",
        fieldFullName: "Account.Industry",
      },
      expect.any(Object),
    );
  });

  it("loads another object page when the sentinel intersects", async () => {
    let intersectionCallback: IntersectionObserverCallback | undefined;
    const originalObserver = globalThis.IntersectionObserver;
    class FakeIntersectionObserver {
      readonly root = null;
      readonly rootMargin = "";
      readonly thresholds = [];

      constructor(callback: IntersectionObserverCallback) {
        intersectionCallback = callback;
      }

      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
      takeRecords = vi.fn(() => []);
    }
    globalThis.IntersectionObserver =
      FakeIntersectionObserver as unknown as typeof IntersectionObserver;
    mockedBackendClient.listObjectsPage
      .mockResolvedValueOnce({
        target: { username: activeOrg.username },
        objects: [{ apiName: "Account", label: "Account", objectType: "standard" }],
        nextCursor: "Account",
      })
      .mockResolvedValueOnce({
        target: { username: activeOrg.username },
        objects: [{ apiName: "Contact", label: "Contact", objectType: "standard" }],
        nextCursor: undefined,
      });

    try {
      render(ObjectExplorer, {
        activeOrg,
        onIsChildStaged: () => false,
        onToggleStagedChild: vi.fn(),
        onToggleAllStagedChildren: vi.fn(),
      });

      await screen.findByRole("button", { name: /^Account Account$/ });
      expect(intersectionCallback).toBeTruthy();
      intersectionCallback?.(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );

      await screen.findByRole("button", { name: /^Contact Contact$/ });
      expect(mockedBackendClient.listObjectsPage).toHaveBeenLastCalledWith({
        target: { username: activeOrg.username },
        cursor: "Account",
        search: undefined,
        limit: 200,
      });
    } finally {
      globalThis.IntersectionObserver = originalObserver;
    }
  });

  it("shows an empty loaded state instead of the waiting-for-org copy", async () => {
    mockedBackendClient.listObjectsPage.mockResolvedValueOnce({
      target: { username: activeOrg.username },
      objects: [],
      nextCursor: undefined,
    });

    render(ObjectExplorer, {
      activeOrg,
      onIsChildStaged: () => false,
      onToggleStagedChild: vi.fn(),
      onToggleAllStagedChildren: vi.fn(),
    });

    await screen.findByRole("heading", { name: "No objects found" });
    expect(screen.queryByText(/Objects will load automatically/i)).toBeNull();
  });

  it("debounces search and keeps cached result sets separate", async () => {
    vi.useFakeTimers();
    mockedBackendClient.listObjectsPage
      .mockResolvedValueOnce({
        target: { username: activeOrg.username },
        objects: [{ apiName: "Account", label: "Account", objectType: "standard" }],
        nextCursor: undefined,
      })
      .mockResolvedValueOnce({
        target: { username: activeOrg.username },
        objects: [{ apiName: "Invoice__c", label: "Invoice", objectType: "custom" }],
        nextCursor: undefined,
      });

    try {
      render(ObjectExplorer, {
        activeOrg,
        onIsChildStaged: () => false,
        onToggleStagedChild: vi.fn(),
        onToggleAllStagedChildren: vi.fn(),
      });

      await screen.findByRole("button", { name: /^Account Account$/ });
      await fireEvent.input(screen.getByLabelText("Filter Objects"), {
        target: { value: "invoice" },
      });
      await vi.advanceTimersByTimeAsync(250);

      await screen.findByRole("button", { name: /^Invoice Invoice__c$/ });
      expect(mockedBackendClient.listObjectsPage).toHaveBeenLastCalledWith({
        target: { username: activeOrg.username },
        cursor: undefined,
        search: "invoice",
        limit: 200,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts a superseding search request while the initial object load is still pending", async () => {
    vi.useFakeTimers();
    mockedBackendClient.listObjectsPage
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValueOnce({
        target: { username: activeOrg.username },
        objects: [{ apiName: "Invoice__c", label: "Invoice", objectType: "custom" }],
        nextCursor: undefined,
      });

    try {
      render(ObjectExplorer, {
        activeOrg,
        onIsChildStaged: () => false,
        onToggleStagedChild: vi.fn(),
        onToggleAllStagedChildren: vi.fn(),
      });

      await screen.findByRole("heading", { name: "Loading objects" });
      const searchInput = screen.getByLabelText("Filter Objects");
      expect(searchInput.hasAttribute("disabled")).toBe(false);

      await fireEvent.input(searchInput, { target: { value: "invoice" } });
      await vi.advanceTimersByTimeAsync(250);

      await waitFor(() => {
        expect(mockedBackendClient.listObjectsPage).toHaveBeenCalledTimes(2);
      });
      await screen.findByRole("button", { name: /^Invoice Invoice__c$/ });
      expect(mockedBackendClient.listObjectsPage).toHaveBeenLastCalledWith({
        target: { username: activeOrg.username },
        cursor: undefined,
        search: "invoice",
        limit: 200,
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("ObjectExplorer stale responses and refresh", () => {
  const firstOrg: OrgSummary = {
    alias: "dev",
    username: "dev@example.com",
    environment: "sandbox",
    isDefault: true,
    authStatus: "connected",
  };
  const secondOrg: OrgSummary = { ...firstOrg, alias: "uat", username: "uat@example.com" };

  const props = {
    onIsChildStaged: () => false,
    onToggleStagedChild: vi.fn(),
    onToggleAllStagedChildren: vi.fn(),
  };

  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => (resolve = done));
    return { promise, resolve };
  }

  function objectPage(username: string, apiName: string) {
    return {
      target: { username },
      objects: [{ apiName, label: apiName, objectType: "standard" as const }],
      nextCursor: undefined,
    };
  }

  function childrenOf(...names: string[]) {
    return {
      target: { username: firstOrg.username },
      objectApiName: "Account",
      children: {
        CustomField: names.map((name) => ({
          fullName: `Account.${name}`,
          childApiName: name,
          parentObject: "Account",
          metadataType: "CustomField",
        })),
      },
      errors: [],
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    objectListCache.clear();
    objectChildrenCache.clear();
    mockedBackendClient.listObjectsPage.mockImplementation(async (request) =>
      objectPage(request.target.username, "Account"),
    );
    mockedBackendClient.listObjectChildren.mockResolvedValue(childrenOf("First__c"));
  });

  it("drops an object page that resolves after the org changed", async () => {
    const stale = deferred<ReturnType<typeof objectPage>>();
    mockedBackendClient.listObjectsPage.mockReturnValueOnce(stale.promise);
    const { rerender } = render(ObjectExplorer, { activeOrg: firstOrg, ...props });

    await rerender({ activeOrg: secondOrg });
    await screen.findByRole("button", { name: /^Account Account$/ });
    stale.resolve(objectPage(firstOrg.username, "Stale__c"));
    await stale.promise;

    expect(screen.queryByRole("button", { name: /Stale__c/ })).toBeNull();
    expect([...objectListCache.keys()]).toEqual([`${secondOrg.username}::`]);
  });

  it("drops children that resolve after the org changed", async () => {
    const stale = deferred<ReturnType<typeof childrenOf>>();
    mockedBackendClient.listObjectChildren
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce(childrenOf("Second__c"));
    const { rerender } = render(ObjectExplorer, { activeOrg: firstOrg, ...props });
    await fireEvent.click(await screen.findByRole("button", { name: /^Account Account$/ }));

    await rerender({ activeOrg: secondOrg });
    await fireEvent.click(await screen.findByRole("button", { name: /^Account Account$/ }));
    await screen.findByRole("button", { name: "Second__c" });
    stale.resolve(childrenOf("Stale__c"));
    await stale.promise;

    expect(screen.queryByRole("button", { name: "Stale__c" })).toBeNull();
    expect(screen.getByRole("button", { name: "Second__c" })).toBeTruthy();
    expect([...objectChildrenCache.keys()]).toEqual([`${secondOrg.username}::account`]);
  });

  it("drops source that resolves after another child was selected", async () => {
    mockedBackendClient.listObjectChildren.mockResolvedValue(childrenOf("First__c", "Second__c"));
    const stale = deferred<{ target: { username: string }; source: string }>();
    mockedBackendClient.getComponentSource
      .mockReturnValueOnce(stale.promise as never)
      .mockResolvedValueOnce({ source: "<second/>" } as never);
    render(ObjectExplorer, { activeOrg: firstOrg, ...props });
    await fireEvent.click(await screen.findByRole("button", { name: /^Account Account$/ }));

    async function openSource() {
      const details = screen.getByText("View Source").closest("details") as HTMLDetailsElement;
      details.open = true;
      await fireEvent(details, new Event("toggle"));
    }

    await fireEvent.click(await screen.findByRole("button", { name: "First__c" }));
    await openSource();
    await fireEvent.click(screen.getByRole("button", { name: "Second__c" }));
    stale.resolve({ target: { username: firstOrg.username }, source: "<first/>" });
    await stale.promise;
    await openSource();

    await screen.findByText("<second/>");
    expect(screen.queryByText("<first/>")).toBeNull();
  });

  it("refetches objects and children from the org on Refresh", async () => {
    mockedBackendClient.listObjectChildren
      .mockResolvedValueOnce(childrenOf("Old__c"))
      .mockResolvedValueOnce(childrenOf("New__c"));
    render(ObjectExplorer, { activeOrg: firstOrg, ...props });
    await fireEvent.click(await screen.findByRole("button", { name: /^Account Account$/ }));
    await screen.findByRole("button", { name: "Old__c" });

    await fireEvent.click(screen.getByRole("button", { name: "Refresh objects" }));
    await waitFor(() => expect(mockedBackendClient.listObjectsPage).toHaveBeenCalledTimes(2));
    expect(mockedBackendClient.listObjectsPage).toHaveBeenLastCalledWith(
      expect.objectContaining({ forceRefresh: true, cursor: undefined }),
    );
    await fireEvent.click(await screen.findByRole("button", { name: /^Account Account$/ }));

    await screen.findByRole("button", { name: "New__c" });
    expect(mockedBackendClient.listObjectChildren).toHaveBeenCalledTimes(2);
  });

  it("reloads the fields on screen when the org is invalidated", async () => {
    mockedBackendClient.listObjectChildren
      .mockResolvedValueOnce(childrenOf("Old__c"))
      .mockResolvedValueOnce(childrenOf("New__c"));
    render(ObjectExplorer, { activeOrg: firstOrg, ...props });
    await fireEvent.click(await screen.findByRole("button", { name: /^Account Account$/ }));
    await screen.findByRole("button", { name: "Old__c" });

    clearOrgCaches(firstOrg.username);

    await screen.findByRole("button", { name: "New__c" });
    expect(screen.queryByRole("button", { name: "Old__c" })).toBeNull();
  });

  it("never shows fields requested before the org was invalidated", async () => {
    const stale = deferred<ReturnType<typeof childrenOf>>();
    mockedBackendClient.listObjectChildren
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValue(childrenOf("New__c"));
    render(ObjectExplorer, { activeOrg: firstOrg, ...props });
    await fireEvent.click(await screen.findByRole("button", { name: /^Account Account$/ }));

    clearOrgCaches(firstOrg.username);
    await screen.findByRole("button", { name: "New__c" });
    stale.resolve(childrenOf("Stale__c"));
    await stale.promise;

    expect(screen.queryByRole("button", { name: "Stale__c" })).toBeNull();
    expect(screen.getByRole("button", { name: "New__c" })).toBeTruthy();
  });
});
