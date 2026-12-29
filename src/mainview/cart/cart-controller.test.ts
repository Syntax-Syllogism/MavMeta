import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { OrgSummary } from "../../shared/org";
import type { MetadataComponentSummary } from "../../shared/metadata";
import type { CrossOrgDeployResult, DestructiveDeployResult } from "../../shared/deploy";
import { OrgMetadataLoader } from "../metadata/org-metadata-loader";
import { unresolvedDeploys } from "../deploy/unresolved-deploys";
import { toStagedItemId, type StagedItem } from "./cart-view-model";
import {
  CartController,
  type CartControllerClient,
  type CartControllerOptions,
} from "./cart-controller.svelte";
import { BackendRequestError } from "../backend/backend-client";

const sourceOrg: OrgSummary = {
  alias: "source-org",
  username: "source@example.com",
  orgId: "00D123456789012345",
  instanceUrl: "https://source.example.com",
  loginUrl: "https://login.salesforce.com",
  environment: "production",
  isDefault: true,
  authStatus: "connected",
};

const targetOrg: OrgSummary = {
  alias: "target-org",
  username: "target@example.com",
  orgId: "00D123456789012346",
  instanceUrl: "https://target.example.com",
  loginUrl: "https://test.salesforce.com",
  environment: "sandbox",
  isDefault: false,
  authStatus: "connected",
};

function component(fullName: string): MetadataComponentSummary {
  return {
    fullName,
    type: "ApexClass",
    fileName: `classes/${fullName}.cls`,
    raw: { fullName },
  };
}

function stagedItem(org: OrgSummary, fullName: string, metadataType = "ApexClass"): StagedItem {
  return {
    id: toStagedItemId(org.username, metadataType, fullName),
    orgUsername: org.username,
    metadataType,
    fullName,
    component: component(fullName),
  };
}

function createClient() {
  return {
    listMetadataComponents: vi.fn(),
    getCrossOrgDiff: vi.fn(),
    startDestructiveDeploy: vi.fn(),
    getDestructiveDeployStatus: vi.fn(),
    cancelDestructiveDeploy: vi.fn(),
    startCrossOrgDeploy: vi.fn(),
    getCrossOrgDeployStatus: vi.fn(),
    cancelCrossOrgDeploy: vi.fn(),
    cancelDeployJob: vi.fn(),
    openOrg: vi.fn(),
  };
}

function createController(overrides: Partial<CartControllerOptions> = {}) {
  const client = createClient();
  const orgMetadata = new OrgMetadataLoader(
    client as unknown as ConstructorParameters<typeof OrgMetadataLoader>[0],
  );
  const statusMessages: string[] = [];
  const invalidateOrgCaches = vi.fn();
  const controller = new CartController({
    orgMetadata,
    client: client as unknown as CartControllerClient,
    getActiveOrg: () => sourceOrg,
    getOrgs: () => [sourceOrg, targetOrg],
    getMetadataApiVersion: () => "58.0",
    setStatusMessage: (message) => {
      statusMessages.push(message);
    },
    invalidateOrgCaches,
    ...overrides,
  });
  return { controller, client, orgMetadata, statusMessages, invalidateOrgCaches };
}

function successfulValidationResult(org: OrgSummary): DestructiveDeployResult {
  return {
    target: { username: org.username },
    mode: "validate",
    environment: org.environment,
    success: true,
    state: "Succeeded",
    message: "Validation succeeded.",
    skipped: [],
    failed: [],
    rawResult: {},
  };
}

describe("CartController", () => {
  beforeEach(() => {
    vi.useRealTimers();
    window.localStorage.clear();
    unresolvedDeploys.set([]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("resets finished validation, compare state and saved-list feedback on org change", () => {
    const { controller, orgMetadata } = createController();
    const invalidateSpy = vi.spyOn(orgMetadata, "invalidate");

    controller.stagedItems = [stagedItem(sourceOrg, "AccountController")];
    controller.cartStep = "result";
    controller.cartAction = "delete";
    controller.deployTypedConfirmation = "source-org";
    controller.lastDeployResult = successfulValidationResult(sourceOrg);
    controller.validationContext = {
      action: "delete",
      orgUsername: sourceOrg.username,
      targetUsername: sourceOrg.username,
      componentSetKey: controller.activeComponentSetKey,
    };
    controller.compareResults = [
      { metadataType: "ApexClass", fullName: "AccountController", state: "Same" },
    ];
    controller.isRunningCompare = true;
    controller.lastSkippedSavedListItems = [{ metadataType: "ApexClass", fullName: "Missing" }];
    controller.isLoadingSavedList = true;

    controller.handleOrgChange();

    expect(controller.lastDeployResult).toBeUndefined();
    expect(controller.validationContext).toBeUndefined();
    expect(controller.cartStep).toBe("list");
    expect(controller.cartAction).toBeUndefined();
    expect(controller.deployTypedConfirmation).toBe("");
    expect(controller.compareResults).toEqual([]);
    expect(controller.isRunningCompare).toBe(false);
    expect(controller.lastSkippedSavedListItems).toEqual([]);
    expect(controller.isLoadingSavedList).toBe(false);
    expect(invalidateSpy).toHaveBeenCalledWith("saved-list");
  });

  it("discards stale validation results when the cart changes", () => {
    const { controller } = createController();

    controller.stagedItems = [stagedItem(sourceOrg, "AccountController")];
    controller.cartStep = "result";
    controller.cartAction = "delete";
    controller.deployTypedConfirmation = "source-org";
    controller.lastDeployResult = successfulValidationResult(sourceOrg);
    controller.validationContext = {
      action: "delete",
      orgUsername: sourceOrg.username,
      targetUsername: sourceOrg.username,
      componentSetKey: controller.activeComponentSetKey,
    };

    controller.toggleStagedItem(component("ContactController"), "ApexClass");

    expect(controller.lastDeployResult).toBeUndefined();
    expect(controller.validationContext).toBeUndefined();
    expect(controller.cartStep).toBe("list");
    expect(controller.cartAction).toBeUndefined();
    expect(controller.deployTypedConfirmation).toBe("");
    expect(controller.stagedItems).toHaveLength(2);
  });

  it("clears only the active org cart and its saved-list feedback", () => {
    const { controller, statusMessages } = createController();

    controller.stagedItems = [
      stagedItem(sourceOrg, "AccountController"),
      stagedItem(targetOrg, "TargetController"),
    ];
    controller.lastSkippedSavedListItems = [{ metadataType: "ApexClass", fullName: "Missing" }];
    controller.isLoadingSavedList = true;
    controller.cartStep = "result";
    controller.cartAction = "delete";
    controller.deployTypedConfirmation = "source-org";
    controller.lastDeployResult = successfulValidationResult(sourceOrg);

    controller.clearActiveOrgCart();

    expect(controller.stagedItems).toEqual([stagedItem(targetOrg, "TargetController")]);
    expect(controller.lastSkippedSavedListItems).toEqual([]);
    expect(controller.isLoadingSavedList).toBe(false);
    expect(controller.cartStep).toBe("list");
    expect(controller.cartAction).toBeUndefined();
    expect(controller.deployTypedConfirmation).toBe("");
    expect(controller.lastDeployResult).toBeUndefined();
    expect(statusMessages.at(-1)).toBe("Cleared cart for active org.");
  });

  it("keeps a running deploy progress view across org and workflow resets", () => {
    const { controller } = createController();
    const runningResult: DestructiveDeployResult = {
      target: { username: sourceOrg.username },
      mode: "deploy",
      environment: "production",
      success: false,
      state: "Unknown",
      message: "Still running",
      skipped: [],
      failed: [],
      rawResult: {},
    };

    controller.stagedItems = [stagedItem(sourceOrg, "AccountController")];
    controller.isCartOpen = true;
    controller.isRunningDeploy = true;
    controller.cartStep = "result";
    controller.cartAction = "delete";
    controller.deployTypedConfirmation = "source-org";
    controller.deployProgressPercent = 40;
    controller.deployProgressMessage = "Running";
    controller.lastDeployResult = runningResult;

    controller.handleOrgChange();
    controller.finishMetadataCartWorkflow();

    expect(controller.isCartOpen).toBe(true);
    expect(controller.isRunningDeploy).toBe(true);
    expect(controller.cartStep).toBe("result");
    expect(controller.cartAction).toBe("delete");
    expect(controller.deployTypedConfirmation).toBe("source-org");
    expect(controller.deployProgressPercent).toBe(40);
    expect(controller.deployProgressMessage).toBe("Running");
    expect(controller.lastDeployResult).toEqual(runningResult);

    controller.closeMetadataCart();
    expect(controller.isCartOpen).toBe(false);
    expect(controller.cartStep).toBe("result");
    expect(controller.cartAction).toBe("delete");
  });

  it("retains an unknown deploy outcome so it stays cancellable after cart or org changes", async () => {
    const { controller, client } = createController();
    const unknownResult: DestructiveDeployResult = {
      target: { username: sourceOrg.username },
      mode: "validate",
      environment: "production",
      success: false,
      state: "Unknown",
      message: "Deploy status is unknown (job 0Afxx0000000001).",
      skipped: [],
      failed: [],
      rawResult: { id: "0Afxx0000000001" },
    };
    client.cancelDestructiveDeploy.mockResolvedValue({
      operationId: "op-unknown",
      canceled: true,
      message: "Deploy cancel request sent.",
    });

    controller.stagedItems = [stagedItem(sourceOrg, "AccountController")];
    controller.cartStep = "result";
    controller.cartAction = "delete";
    controller.deployTypedConfirmation = "source-org";
    controller.lastDeployResult = unknownResult;
    controller.validationContext = undefined;
    controller.unknownDeployOperationId = "op-unknown";

    controller.discardStaleDeployResult();
    controller.handleOrgChange();
    controller.toggleStagedItem(component("ContactController"), "ApexClass");

    expect(controller.lastDeployResult).toEqual(unknownResult);
    expect(controller.cartStep).toBe("result");
    expect(controller.cartAction).toBe("delete");
    expect(controller.deployTypedConfirmation).toBe("source-org");

    await controller.cancelRunningDeploy();

    expect(client.cancelDestructiveDeploy).toHaveBeenCalledWith({ operationId: "op-unknown" });
    expect(client.cancelCrossOrgDeploy).not.toHaveBeenCalled();
  });

  it.each([
    ["the original job after a lookup miss", true],
    ["no job when the cancel merely failed", false],
  ])("cancels %s, even if the result changes meanwhile", async (_, operationNotFound) => {
    const { controller, client, statusMessages } = createController();
    const unknownResult = (username: string, jobId: string): DestructiveDeployResult => ({
      target: { username },
      mode: "deploy",
      environment: "sandbox",
      success: false,
      state: "Unknown",
      message: "Deploy status is unknown.",
      skipped: [],
      failed: [],
      rawResult: { id: jobId },
    });
    let respond!: (value: unknown) => void;
    client.cancelDestructiveDeploy.mockReturnValue(
      new Promise((resolve) => (respond = resolve)) as never,
    );
    client.cancelDeployJob.mockResolvedValue({
      jobId: "0Afxx0000000001",
      canceled: true,
      message: "Deploy cancel request sent.",
    });
    controller.lastDeployResult = unknownResult(sourceOrg.username, "0Afxx0000000001");
    controller.unknownDeployOperationId = "first-op";

    const cancel = controller.cancelRunningDeploy();
    controller.lastDeployResult = unknownResult(targetOrg.username, "0Afxx0000000009");
    controller.unknownDeployOperationId = "second-op";
    respond({
      operationId: "first-op",
      canceled: false,
      message: "Cancel failed.",
      operationNotFound,
    });
    await cancel;

    if (operationNotFound) {
      expect(client.cancelDeployJob).toHaveBeenCalledExactlyOnceWith({
        orgUsername: sourceOrg.username,
        jobId: "0Afxx0000000001",
      });
    } else {
      expect(client.cancelDeployJob).not.toHaveBeenCalled();
      expect(statusMessages.at(-1)).toBe("Cancel failed.");
    }
  });

  it("reports why a compare was refused", async () => {
    const { controller, client, statusMessages } = createController();
    client.getCrossOrgDiff.mockRejectedValue(
      new Error("At most 200 components can be compared at once."),
    );
    controller.stagedItems = [stagedItem(sourceOrg, "AccountController")];
    controller.cartAction = "compare";
    controller.compareTargetUsername = targetOrg.username;

    await controller.runCompareFromCart();

    expect(client.getCrossOrgDiff).toHaveBeenCalled();
    expect(statusMessages.at(-1)).toBe("At most 200 components can be compared at once.");
    expect(controller.isRunningCompare).toBe(false);
  });

  it("loads a saved list and reports skipped items", async () => {
    const { controller, client, statusMessages } = createController();
    controller.savedMetadataShoppingLists = [
      {
        id: "saved-1",
        name: "Saved classes",
        createdAt: "2026-05-19T00:00:00.000Z",
        updatedAt: "2026-05-19T00:00:00.000Z",
        items: [
          { metadataType: "ApexClass", fullName: "AccountController" },
          { metadataType: "ApexClass", fullName: "MissingController" },
        ],
      },
    ];
    client.listMetadataComponents.mockResolvedValue({
      target: { username: sourceOrg.username },
      metadataType: "ApexClass",
      components: [component("AccountController")],
      errors: [],
    });

    await controller.loadSavedShoppingList("saved-1");

    expect(controller.stagedItems).toEqual([stagedItem(sourceOrg, "AccountController")]);
    expect(controller.lastSkippedSavedListItems).toEqual([
      { metadataType: "ApexClass", fullName: "MissingController" },
    ]);
    expect(controller.isLoadingSavedList).toBe(false);
    expect(statusMessages.at(-1)).toBe(
      'Loaded 1 items from "Saved classes". 1 were not found and were skipped.',
    );
  });

  it("drops a saved-list load response that arrives after an org change", async () => {
    const { controller, client, statusMessages } = createController();
    controller.savedMetadataShoppingLists = [
      {
        id: "saved-1",
        name: "Saved classes",
        createdAt: "2026-05-19T00:00:00.000Z",
        updatedAt: "2026-05-19T00:00:00.000Z",
        items: [{ metadataType: "ApexClass", fullName: "AccountController" }],
      },
    ];
    const pending = Promise.withResolvers<unknown>();
    client.listMetadataComponents.mockReturnValueOnce(pending.promise);

    const load = controller.loadSavedShoppingList("saved-1");
    expect(controller.isLoadingSavedList).toBe(true);

    controller.handleOrgChange();
    expect(controller.isLoadingSavedList).toBe(false);

    pending.resolve({
      target: { username: sourceOrg.username },
      metadataType: "ApexClass",
      components: [component("AccountController")],
      errors: [],
    });
    await load;

    expect(controller.stagedItems).toEqual([]);
    expect(controller.lastSkippedSavedListItems).toEqual([]);
    expect(controller.isLoadingSavedList).toBe(false);
    expect(statusMessages.some((message) => message.includes("Loaded 1 items"))).toBe(false);
  });

  it("keeps a deploy unresolved and cancellable when polling fails after it started", async () => {
    vi.useFakeTimers();
    try {
      const { controller, client, statusMessages } = createController();
      const jobId = "0Afxx0000000002AAA";
      client.startDestructiveDeploy.mockResolvedValue({ operationId: "lost-op" });
      client.getDestructiveDeployStatus
        .mockResolvedValueOnce({
          operationId: "lost-op",
          status: "running",
          percentComplete: 40,
          message: "Deploy in progress.",
          jobId,
        })
        .mockRejectedValue(new BackendRequestError(404, "Deploy operation not found."));
      client.cancelDestructiveDeploy.mockResolvedValue({
        operationId: "lost-op",
        canceled: false,
        message: "Deploy operation not found.",
        operationNotFound: true,
      });
      client.cancelDeployJob.mockResolvedValue({
        jobId,
        canceled: true,
        message: "Deploy cancel request sent.",
      });

      controller.stagedItems = [stagedItem(sourceOrg, "AccountController")];
      controller.cartAction = "delete";

      const run = controller.runDeleteFromCart();
      await vi.advanceTimersByTimeAsync(6000);
      await run;

      expect(controller.lastDeployResult).toMatchObject({
        target: { username: sourceOrg.username },
        state: "Unknown",
        rawResult: { id: jobId },
      });
      expect(controller.unknownDeployOperationId).toBe("lost-op");
      expect(controller.isRunningDeploy).toBe(false);
      expect(statusMessages.at(-1)).toContain(`(job ${jobId})`);
      expect(get(unresolvedDeploys)).toEqual([
        expect.objectContaining({ jobId, orgUsername: sourceOrg.username }),
      ]);

      await controller.cancelRunningDeploy();

      expect(client.cancelDestructiveDeploy).toHaveBeenCalledWith({ operationId: "lost-op" });
      expect(client.cancelDeployJob).toHaveBeenCalledWith({
        orgUsername: sourceOrg.username,
        jobId,
      });
      expect(statusMessages.at(-1)).toBe("Deploy cancel request sent.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("runs and cancels a cross-org deploy whose outcome is unknown", async () => {
    vi.useFakeTimers();
    try {
      const { controller, client, statusMessages } = createController();
      const unknownResult: CrossOrgDeployResult = {
        source: { username: sourceOrg.username },
        target: { username: targetOrg.username },
        mode: "validate",
        environment: targetOrg.environment,
        success: false,
        state: "Unknown",
        message: "Deploy status is unknown (job 0Afxx0000000001).",
        skipped: [],
        failed: [],
        rawResult: { id: "0Afxx0000000001" },
      };
      client.startCrossOrgDeploy.mockResolvedValue({ operationId: "cross-op" });
      client.getCrossOrgDeployStatus.mockResolvedValue({
        operationId: "cross-op",
        status: "unknown",
        percentComplete: 40,
        message: unknownResult.message,
        result: unknownResult,
      });
      client.cancelCrossOrgDeploy.mockResolvedValue({
        operationId: "cross-op",
        canceled: true,
        message: "Deploy cancel request sent.",
      });

      controller.stagedItems = [stagedItem(sourceOrg, "AccountController")];
      controller.cartAction = "deploy";
      controller.compareTargetUsername = targetOrg.username;

      const run = controller.runCrossOrgDeployFromCart();
      await vi.advanceTimersByTimeAsync(3000);
      await run;

      expect(client.startCrossOrgDeploy).toHaveBeenCalledWith({
        source: { username: sourceOrg.username },
        target: { username: targetOrg.username },
        mode: "validate",
        components: [{ metadataType: "ApexClass", fullName: "AccountController" }],
      });
      expect(controller.lastDeployResult).toEqual(unknownResult);
      expect(controller.unknownDeployOperationId).toBe("cross-op");
      expect(controller.cartStep).toBe("result");
      expect(controller.isRunningDeploy).toBe(false);
      expect(statusMessages.at(-1)).toBe(unknownResult.message);
      expect(get(unresolvedDeploys)).toEqual([
        expect.objectContaining({
          jobId: "0Afxx0000000001",
          orgUsername: targetOrg.username,
          label: "Cross-org validation",
        }),
      ]);

      controller.handleOrgChange();
      expect(controller.lastDeployResult).toEqual(unknownResult);

      await controller.cancelRunningDeploy();
      expect(client.cancelCrossOrgDeploy).toHaveBeenCalledWith({ operationId: "cross-op" });
      expect(client.cancelDestructiveDeploy).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("removes deployed items while keeping skipped and other-org items", () => {
    const { controller } = createController();
    const deployed = stagedItem(sourceOrg, "AccountController");
    const skipped = stagedItem(sourceOrg, "ContactController");
    const otherOrg = stagedItem(targetOrg, "TargetController");
    controller.stagedItems = [deployed, skipped, otherOrg];

    controller.applyDeployResult({
      target: { username: sourceOrg.username },
      mode: "deploy",
      environment: "production",
      success: true,
      state: "Succeeded",
      message: "Deployed.",
      skipped: [{ metadataType: "ApexClass", fullName: "ContactController", reason: "Skipped" }],
      failed: [],
      rawResult: {},
    });

    expect(controller.stagedItems).toEqual([skipped, otherOrg]);

    controller.stagedItems = [deployed, skipped];
    controller.applyDeployResult({
      target: { username: sourceOrg.username },
      mode: "deploy",
      environment: "production",
      success: false,
      state: "Failed",
      message: "Deploy failed.",
      skipped: [],
      failed: [{ metadataType: "ApexClass", fullName: "AccountController", problem: "In use" }],
      rawResult: {},
    });
    expect(controller.stagedItems).toEqual([deployed, skipped]);
  });
});

describe("CartController saved-list storage", () => {
  const currentKey = "mavmeta.savedMetadataShoppingLists.v1";
  const legacyKey = "rogueforce.savedMetadataShoppingLists.v1";

  function savedList(name: string) {
    return {
      id: name,
      name,
      createdAt: "2026-05-19T00:00:00.000Z",
      updatedAt: "2026-05-19T00:00:00.000Z",
      items: [{ metadataType: "ApexClass", fullName: "AccountController" }],
    };
  }

  function payload(name: string, version = 1) {
    return JSON.stringify({ version, lists: [savedList(name)] });
  }

  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("moves lists from the old key to the current key", () => {
    window.localStorage.setItem(legacyKey, payload("old"));
    const { controller } = createController();

    controller.restoreSavedMetadataShoppingLists();

    expect(controller.savedMetadataShoppingLists).toEqual([savedList("old")]);
    expect(window.localStorage.getItem(currentKey)).toBe(payload("old"));
    expect(window.localStorage.getItem(legacyKey)).toBeNull();
  });

  it("prefers the current key and removes the old one", () => {
    window.localStorage.setItem(currentKey, payload("new"));
    window.localStorage.setItem(legacyKey, payload("old"));
    const { controller } = createController();

    controller.restoreSavedMetadataShoppingLists();

    expect(controller.savedMetadataShoppingLists).toEqual([savedList("new")]);
    expect(window.localStorage.getItem(legacyKey)).toBeNull();
  });

  it("does nothing when neither key exists", () => {
    const { controller } = createController();

    controller.restoreSavedMetadataShoppingLists();

    expect(controller.savedMetadataShoppingLists).toEqual([]);
    expect(window.localStorage.length).toBe(0);
  });

  it.each([currentKey, legacyKey])("removes a corrupt value under %s", (key) => {
    window.localStorage.setItem(key, "{not json");
    const { controller } = createController();

    controller.restoreSavedMetadataShoppingLists();

    expect(controller.savedMetadataShoppingLists).toEqual([]);
    expect(window.localStorage.length).toBe(0);
  });

  it("keeps an old payload with an unknown version", () => {
    window.localStorage.setItem(legacyKey, payload("future", 2));
    const { controller } = createController();

    controller.restoreSavedMetadataShoppingLists();
    controller.persistSavedMetadataShoppingLists();

    expect(controller.savedMetadataShoppingLists).toEqual([]);
    expect(window.localStorage.getItem(legacyKey)).toBe(payload("future", 2));
    expect(window.localStorage.getItem(currentKey)).toBeNull();
  });

  function failWrites() {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    return vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
  }

  it("shows the lists and keeps the old key when the current key cannot be written", () => {
    window.localStorage.setItem(legacyKey, payload("old"));
    failWrites();
    const { controller } = createController();

    controller.restoreSavedMetadataShoppingLists();
    expect(() => controller.persistSavedMetadataShoppingLists()).not.toThrow();

    expect(controller.savedMetadataShoppingLists).toEqual([savedList("old")]);
    expect(window.localStorage.getItem(legacyKey)).toBe(payload("old"));
    expect(window.localStorage.getItem(currentKey)).toBeNull();
  });

  it("removes the old key once a later write succeeds", () => {
    window.localStorage.setItem(legacyKey, payload("old"));
    const setItem = failWrites();
    const { controller } = createController();
    controller.restoreSavedMetadataShoppingLists();
    setItem.mockRestore();

    controller.persistSavedMetadataShoppingLists();

    expect(window.localStorage.getItem(currentKey)).toBe(payload("old"));
    expect(window.localStorage.getItem(legacyKey)).toBeNull();
  });

  const writeFailure = /Could not save your saved lists/;

  function reloadedLists() {
    const { controller } = createController();
    controller.restoreSavedMetadataShoppingLists();
    return controller.savedMetadataShoppingLists;
  }

  it.each([
    ["rename", (controller: CartController) => controller.renameSavedShoppingList("old")],
    ["partial deletion", (controller: CartController) => controller.deleteSavedShoppingList("old")],
  ])("reports a %s that cannot be written and reloads the old lists", (_label, edit) => {
    const stored = JSON.stringify({ version: 1, lists: [savedList("old"), savedList("other")] });
    window.localStorage.setItem(legacyKey, stored);
    failWrites();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.spyOn(window, "prompt").mockReturnValue("renamed");
    const { controller, statusMessages } = createController();
    controller.restoreSavedMetadataShoppingLists();

    edit(controller);
    controller.persistSavedMetadataShoppingLists();

    expect(statusMessages.at(-1)).toMatch(writeFailure);
    expect(reloadedLists()).toEqual([savedList("old"), savedList("other")]);
    expect(window.localStorage.getItem(legacyKey)).toBe(stored);
  });

  it("withdraws the saved indicator when a save cannot be written", () => {
    window.localStorage.setItem(currentKey, payload("old"));
    failWrites();
    const { controller, statusMessages } = createController();
    controller.restoreSavedMetadataShoppingLists();
    controller.stagedItems = [stagedItem(sourceOrg, "AccountController")];
    controller.saveListName = "fresh";

    controller.saveCurrentCartAsSavedList();
    controller.persistSavedMetadataShoppingLists();

    expect(controller.isListSaved).toBe(false);
    expect(statusMessages.at(-1)).toMatch(writeFailure);
    expect(reloadedLists()).toEqual([savedList("old")]);
  });

  it.each([
    ["is corrupt", "{not json"],
    ["is empty", ""],
    ["has an unknown version", payload("future", 2)],
  ])("migrates the old key when the current value %s", (_label, current) => {
    window.localStorage.setItem(currentKey, current);
    window.localStorage.setItem(legacyKey, payload("old"));

    expect(reloadedLists()).toEqual([savedList("old")]);
    expect(window.localStorage.getItem(currentKey)).toBe(payload("old"));
    expect(window.localStorage.getItem(legacyKey)).toBeNull();
  });

  it("keeps the old key when the current value is corrupt and writes fail", () => {
    window.localStorage.setItem(currentKey, "{not json");
    window.localStorage.setItem(legacyKey, payload("old"));
    failWrites();

    expect(reloadedLists()).toEqual([savedList("old")]);
    expect(window.localStorage.getItem(legacyKey)).toBe(payload("old"));
  });

  it("does not bring back lists deleted after a failed migration", () => {
    window.localStorage.setItem(legacyKey, payload("old"));
    failWrites();
    const { controller } = createController();
    controller.restoreSavedMetadataShoppingLists();

    controller.savedMetadataShoppingLists = [];
    controller.persistSavedMetadataShoppingLists();

    expect(window.localStorage.length).toBe(0);
  });
});
