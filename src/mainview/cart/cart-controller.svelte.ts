import { isProductionLike, type OrgSummary } from "../../shared/org";
import type { CrossOrgDiffResult, MetadataComponentSummary } from "../../shared/metadata";
import type {
  CrossOrgDeployResult,
  CrossOrgDeployStatusResponse,
  DestructiveDeployResult,
  DestructiveDeployStatusResponse,
  HitListComponentInput,
} from "../../shared/deploy";
import { BackendRequestError } from "../backend/backend-client";
import type { backendClient } from "../backend/backend-client";
import type { OrgMetadataLoader } from "../metadata/org-metadata-loader";
import { toErrorMessage } from "../error-message";
import {
  buildPreflightSkippedComponents,
  getDeployConfirmationPhrase,
} from "../deploy/deploy-view-model";
import { trackUnresolvedDeploy } from "../deploy/unresolved-deploys";
import {
  buildComponentSetKey,
  buildStagedItemGroups,
  deriveSingleSourceOrgUsername,
  formatItemCount,
  getCartTitle,
  listEligibleTargetOrgs,
  toStagedItemId,
  type CartAction,
  type CartStep,
  type StagedItem,
} from "./cart-view-model";
import {
  buildPackageXml,
  DEFAULT_METADATA_API_VERSION,
  parsePackageXml,
  LEGACY_SAVED_METADATA_SHOPPING_LISTS_STORAGE_KEY,
  parseSavedMetadataShoppingListsPayload,
  SAVED_METADATA_SHOPPING_LISTS_STORAGE_KEY,
  serializeSavedMetadataShoppingLists,
  type SavedMetadataShoppingList,
  type SavedMetadataShoppingListItem,
} from "./saved-shopping-lists";
import type { DeployMode } from "./types";

const STAGED_ITEMS_STORAGE_KEY = "mavmeta:staged-items";
const SAVED_LIST_WRITE_FAILED_MESSAGE =
  "Could not save your saved lists to browser storage. Changes to them will be lost on reload.";
const DEPLOY_STATUS_POLL_INTERVAL_MS = 3000;
export const COMPARE_QUIRKY_MESSAGE_INTERVAL_MS = 3000;
const DEPLOYMENT_STATUS_START_PATH = "/lightning/setup/DeployStatus/home";

const quirkyDeployMessages = [
  "deconstructing safeguards",
  "discombobulating metadata",
  "calibrating meltdown vectors",
  "untangling component entropy",
  "aligning destructive payload",
];

export const CART_WORKFLOW_STEPS: Array<{ step: CartStep; label: string }> = [
  { step: "list", label: "List" },
  { step: "actions", label: "Actions" },
  { step: "confirm", label: "Confirm" },
  { step: "result", label: "Result" },
];

/** What a successful validation covered; it only authorizes deploying exactly that. */
export type ValidationContext = {
  action: "delete" | "deploy";
  orgUsername: string;
  targetUsername: string;
  componentSetKey: string;
};

export type CartControllerClient = Pick<
  typeof backendClient,
  | "listMetadataComponents"
  | "getCrossOrgDiff"
  | "startDestructiveDeploy"
  | "getDestructiveDeployStatus"
  | "cancelDestructiveDeploy"
  | "startCrossOrgDeploy"
  | "getCrossOrgDeployStatus"
  | "cancelCrossOrgDeploy"
  | "cancelDeployJob"
  | "openOrg"
>;

export type CartControllerOptions = {
  orgMetadata: OrgMetadataLoader;
  client: CartControllerClient;
  getActiveOrg: () => OrgSummary | undefined;
  getOrgs: () => OrgSummary[];
  getMetadataApiVersion: () => string | undefined;
  setStatusMessage: (message: string) => void;
  invalidateOrgCaches: (username: string) => void;
};

/**
 * Owns staged metadata, cart workflow, deploy/compare state and saved-list workflows.
 *
 * Reset contract:
 * - Org changes call `handleOrgChange()`: finished deploy/validation results are dropped,
 *   in-flight compare and saved-list loads are invalidated, and their feedback is cleared.
 *   A running deploy keeps its progress view, and an Unknown result stays cancellable.
 * - Cart changes call `discardStaleDeployResult()` after mutating staged items; a finished
 *   validation/deploy result is dropped once the cart no longer matches it.
 * - Workflow resets use `openMetadataCart()`, `closeMetadataCart()`,
 *   `finishMetadataCartWorkflow()` and `resetCartWorkflowState()`.
 */
export class CartController {
  private readonly deps!: CartControllerOptions;

  stagedItems = $state<StagedItem[]>([]);
  isCartOpen = $state(false);
  cartStep = $state<CartStep>("list");
  cartAction = $state<CartAction | undefined>();
  saveListName = $state("");
  isListSaved = $state(false);
  private saveListToastTimer: ReturnType<typeof setTimeout> | undefined;
  savedMetadataShoppingLists = $state<SavedMetadataShoppingList[]>([]);
  isLoadingSavedList = $state(false);
  lastSkippedSavedListItems = $state<SavedMetadataShoppingListItem[]>([]);
  runMode = $state<DeployMode>("validate");
  deployTypedConfirmation = $state("");
  isRunningDeploy = $state(false);
  quirkyDeployMessageIndex = $state(0);
  lastDeployResult = $state<DestructiveDeployResult | CrossOrgDeployResult | undefined>();
  validationContext = $state<ValidationContext | undefined>();
  activeDeployOperationId = $state<string | undefined>();
  // Kept after polling ends so a deploy with an unknown outcome can still be cancelled.
  unknownDeployOperationId: string | undefined;
  deployProgressPercent = $state(0);
  deployProgressMessage = $state("");
  compareTargetUsername = $state<string | undefined>();
  isRunningCompare = $state(false);
  compareResults = $state<CrossOrgDiffResult[]>([]);

  activeOrgLabel = $derived.by(() => {
    const activeOrg = this.deps.getActiveOrg();
    return activeOrg?.alias ?? activeOrg?.username ?? "No active org";
  });
  activeOrgStagedItems = $derived.by(() => {
    const activeOrg = this.deps.getActiveOrg();
    return activeOrg
      ? this.stagedItems.filter((item) => item.orgUsername === activeOrg.username)
      : [];
  });
  stagedItemGroups = $derived(buildStagedItemGroups(this.activeOrgStagedItems));
  sourceOrgUsername = $derived(deriveSingleSourceOrgUsername(this.activeOrgStagedItems));
  sourceOrgLabel = $derived.by(() => {
    const sourceUsername = this.sourceOrgUsername;
    return (
      this.deps.getOrgs().find((org) => org.username === sourceUsername)?.alias ??
      sourceUsername ??
      "Unknown source org"
    );
  });
  compareTargetOptions = $derived(
    listEligibleTargetOrgs(this.deps.getOrgs(), this.sourceOrgUsername),
  );
  selectedCrossTargetOrg = $derived(
    this.deps.getOrgs().find((org) => org.username === this.compareTargetUsername),
  );
  compareTargetLabel = $derived(
    this.selectedCrossTargetOrg?.alias ?? this.compareTargetUsername ?? "Select target org",
  );
  isProductionLikeTarget = $derived(isProductionLike(this.deps.getActiveOrg()));
  isCrossTargetProductionLike = $derived(isProductionLike(this.selectedCrossTargetOrg));
  deployConfirmationPhrase = $derived(
    getDeployConfirmationPhrase(
      this.cartAction === "deploy"
        ? this.compareTargetLabel === "Select target org"
          ? undefined
          : this.compareTargetLabel
        : (this.deps.getActiveOrg()?.alias ?? this.deps.getActiveOrg()?.username),
    ),
  );
  deployTypedConfirmationMatches = $derived(
    this.deployTypedConfirmation === this.deployConfirmationPhrase,
  );
  preflightSkippedComponents = $derived(buildPreflightSkippedComponents(this.activeOrgStagedItems));
  preflightDeployableCount = $derived(
    this.activeOrgStagedItems.length - this.preflightSkippedComponents.length,
  );
  canRunDeleteAction = $derived(
    (this.cartAction === "delete" || this.cartAction === "deploy") &&
      this.preflightDeployableCount > 0 &&
      !this.isRunningDeploy,
  );
  activeComponentSetKey = $derived(buildComponentSetKey(this.activeOrgStagedItems));
  isValidationCurrent = $derived.by(() => {
    const activeOrg = this.deps.getActiveOrg();
    const validationContext = this.validationContext;
    return (
      validationContext !== undefined &&
      validationContext.action === this.cartAction &&
      validationContext.orgUsername === activeOrg?.username &&
      validationContext.targetUsername ===
        (this.cartAction === "deploy" ? this.compareTargetUsername : activeOrg?.username) &&
      validationContext.componentSetKey === this.activeComponentSetKey
    );
  });
  canDeployValidatedResult = $derived(
    this.cartAction === "delete" &&
      this.isValidationCurrent &&
      this.lastDeployResult?.state === "Succeeded" &&
      this.lastDeployResult.mode === "validate" &&
      this.activeOrgStagedItems.length > 0 &&
      this.preflightDeployableCount > 0 &&
      !this.isRunningDeploy,
  );
  canDeployValidatedCrossOrgResult = $derived(
    this.cartAction === "deploy" &&
      this.isValidationCurrent &&
      this.lastDeployResult?.state === "Succeeded" &&
      this.lastDeployResult.mode === "validate" &&
      this.activeOrgStagedItems.length > 0 &&
      this.preflightDeployableCount > 0 &&
      !this.isRunningDeploy,
  );
  quirkyDeployMessage = $derived(
    quirkyDeployMessages[this.quirkyDeployMessageIndex % quirkyDeployMessages.length],
  );
  cartStepIndex = $derived(
    CART_WORKFLOW_STEPS.findIndex((workflowStep) => workflowStep.step === this.cartStep),
  );
  cartTitle = $derived(getCartTitle(this.cartStep));
  cartSubtitle = $derived(
    `${formatItemCount(this.activeOrgStagedItems.length)} staged from ${this.activeOrgLabel}`,
  );

  // Set when lists loaded from the old storage key could not be written to the current one.
  private hasUnmigratedSavedLists = false;
  private hasSavedListWriteFailed = false;

  constructor(deps: CartControllerOptions) {
    this.deps = deps;
  }

  restoreStagedItemsFromStorage() {
    if (typeof window === "undefined") return;
    const serialized = localStorage.getItem(STAGED_ITEMS_STORAGE_KEY);
    if (!serialized) return;
    try {
      const parsed = JSON.parse(serialized);
      if (!Array.isArray(parsed)) {
        localStorage.removeItem(STAGED_ITEMS_STORAGE_KEY);
        return;
      }
      this.stagedItems = parsed.filter(isStoredStagedItem);
    } catch {
      localStorage.removeItem(STAGED_ITEMS_STORAGE_KEY);
    }
  }

  restoreSavedMetadataShoppingLists() {
    if (typeof window === "undefined") return;
    const serialized = localStorage.getItem(SAVED_METADATA_SHOPPING_LISTS_STORAGE_KEY);
    if (serialized !== null) {
      let lists: SavedMetadataShoppingList[] = [];
      try {
        lists = parseSavedMetadataShoppingListsPayload(serialized);
      } catch {
        localStorage.removeItem(SAVED_METADATA_SHOPPING_LISTS_STORAGE_KEY);
      }
      if (lists.length) {
        this.savedMetadataShoppingLists = lists;
        // A copy left behind would bring deleted lists back once the current key is removed.
        localStorage.removeItem(LEGACY_SAVED_METADATA_SHOPPING_LISTS_STORAGE_KEY);
        return;
      }
    }
    // The current key holds no readable lists, so the old one may be the only copy.
    this.migrateLegacySavedMetadataShoppingLists();
  }

  private migrateLegacySavedMetadataShoppingLists() {
    const serialized = localStorage.getItem(LEGACY_SAVED_METADATA_SHOPPING_LISTS_STORAGE_KEY);
    if (!serialized) return;
    let lists: SavedMetadataShoppingList[];
    try {
      lists = parseSavedMetadataShoppingListsPayload(serialized);
    } catch {
      localStorage.removeItem(LEGACY_SAVED_METADATA_SHOPPING_LISTS_STORAGE_KEY);
      return;
    }
    // Nothing readable, such as an unknown version: leave the old value in place.
    if (!lists.length) return;
    this.savedMetadataShoppingLists = lists;
    try {
      localStorage.setItem(SAVED_METADATA_SHOPPING_LISTS_STORAGE_KEY, serialized);
    } catch (error) {
      console.warn("Could not move saved lists to the current storage key.", error);
      this.hasUnmigratedSavedLists = true;
      return;
    }
    localStorage.removeItem(LEGACY_SAVED_METADATA_SHOPPING_LISTS_STORAGE_KEY);
  }

  persistStagedItems() {
    if (typeof window === "undefined") return;
    if (!this.stagedItems.length) {
      localStorage.removeItem(STAGED_ITEMS_STORAGE_KEY);
      return;
    }
    localStorage.setItem(STAGED_ITEMS_STORAGE_KEY, JSON.stringify(this.stagedItems));
  }

  persistSavedMetadataShoppingLists() {
    if (typeof window === "undefined") return;
    if (!this.savedMetadataShoppingLists.length) {
      localStorage.removeItem(SAVED_METADATA_SHOPPING_LISTS_STORAGE_KEY);
      this.hasSavedListWriteFailed = false;
      this.discardUnmigratedSavedLists();
      return;
    }
    try {
      localStorage.setItem(
        SAVED_METADATA_SHOPPING_LISTS_STORAGE_KEY,
        serializeSavedMetadataShoppingLists(this.savedMetadataShoppingLists),
      );
    } catch (error) {
      console.warn("Could not write the saved lists to storage.", error);
      this.hasSavedListWriteFailed = true;
      // Withdraw the success report of the edit that led here.
      this.isListSaved = false;
      this.deps.setStatusMessage(SAVED_LIST_WRITE_FAILED_MESSAGE);
      return;
    }
    this.hasSavedListWriteFailed = false;
    this.discardUnmigratedSavedLists();
  }

  private discardUnmigratedSavedLists() {
    if (!this.hasUnmigratedSavedLists) return;
    localStorage.removeItem(LEGACY_SAVED_METADATA_SHOPPING_LISTS_STORAGE_KEY);
    this.hasUnmigratedSavedLists = false;
  }

  pruneStagedItemsForOrgs() {
    const orgs = this.deps.getOrgs();
    if (!orgs.length || !this.stagedItems.length) return;
    const validOrgUsernames = new Set(orgs.map((org) => org.username));
    const nextStagedItems = this.stagedItems.filter((item) =>
      validOrgUsernames.has(item.orgUsername),
    );
    if (nextStagedItems.length !== this.stagedItems.length) {
      this.stagedItems = nextStagedItems;
    }
  }

  toggleStagedItem(component: MetadataComponentSummary, metadataType: string) {
    const activeOrg = this.deps.getActiveOrg();
    if (!activeOrg) {
      this.deps.setStatusMessage("Select an active org before staging metadata.");
      return;
    }

    const id = toStagedItemId(activeOrg.username, metadataType, component.fullName);
    const existing = this.stagedItems.find((item) => item.id === id);

    if (existing) {
      this.stagedItems = this.stagedItems.filter((item) => item.id !== id);
      this.discardStaleDeployResult();
      this.deps.setStatusMessage(`Unstaged ${component.fullName}.`);
      return;
    }

    this.stagedItems = [
      ...this.stagedItems,
      {
        id,
        orgUsername: activeOrg.username,
        metadataType,
        fullName: component.fullName,
        component,
      },
    ];
    this.discardStaleDeployResult();
    this.deps.setStatusMessage(`Staged ${component.fullName}.`);
  }

  toggleAllStagedItems(components: MetadataComponentSummary[], metadataType: string) {
    const activeOrg = this.deps.getActiveOrg();
    if (!activeOrg) {
      this.deps.setStatusMessage("Select an active org before staging metadata.");
      return;
    }

    const componentIds = components.map((component) =>
      toStagedItemId(activeOrg.username, metadataType, component.fullName),
    );
    const stagedInBatch = this.stagedItems.filter((item) => componentIds.includes(item.id));
    const allStaged = stagedInBatch.length === components.length && components.length > 0;

    if (allStaged) {
      this.stagedItems = this.stagedItems.filter((item) => !componentIds.includes(item.id));
      this.deps.setStatusMessage(`Unstaged ${components.length} items.`);
    } else {
      const alreadyStagedIds = new Set(stagedInBatch.map((item) => item.id));
      const newStagedItems: StagedItem[] = components
        .filter(
          (component) =>
            !alreadyStagedIds.has(
              toStagedItemId(activeOrg.username, metadataType, component.fullName),
            ),
        )
        .map((component) => ({
          id: toStagedItemId(activeOrg.username, metadataType, component.fullName),
          orgUsername: activeOrg.username,
          metadataType,
          fullName: component.fullName,
          component,
        }));
      this.stagedItems = [...this.stagedItems, ...newStagedItems];
      this.deps.setStatusMessage(
        `Staged ${newStagedItems.length} new items (${components.length} total in batch).`,
      );
    }
    this.discardStaleDeployResult();
  }

  isComponentStaged(component: MetadataComponentSummary, metadataType: string) {
    const activeOrg = this.deps.getActiveOrg();
    if (!activeOrg) {
      return false;
    }

    const id = toStagedItemId(activeOrg.username, metadataType, component.fullName);
    return this.stagedItems.some((item) => item.id === id);
  }

  removeStagedItem(itemId: string) {
    this.stagedItems = this.stagedItems.filter((item) => item.id !== itemId);
    this.discardStaleDeployResult();
  }

  removeStagedItemsForOrg(orgUsername: string) {
    this.stagedItems = this.stagedItems.filter((item) => item.orgUsername !== orgUsername);
    this.discardStaleDeployResult();
  }

  /**
   * Drops a finished result once the org or cart it describes has changed. A running deploy keeps
   * its progress view, and an unknown outcome is kept so the deploy can still be cancelled.
   */
  discardStaleDeployResult() {
    if (this.isRunningDeploy || !this.lastDeployResult || this.lastDeployResult.state === "Unknown")
      return;
    this.lastDeployResult = undefined;
    this.validationContext = undefined;
    if (this.cartStep === "result") {
      this.cartStep = "list";
      this.cartAction = undefined;
      this.deployTypedConfirmation = "";
    }
  }

  /** Explicit org-change reset contract; App clears metadata state separately. */
  handleOrgChange() {
    this.discardStaleDeployResult();
    this.isRunningCompare = false;
    this.compareResults = [];
    this.clearSavedListLoadFeedback();
  }

  clearActiveOrgCart() {
    const activeOrg = this.deps.getActiveOrg();
    if (!activeOrg) {
      return;
    }

    this.stagedItems = this.stagedItems.filter((item) => item.orgUsername !== activeOrg.username);
    this.discardStaleDeployResult();
    this.clearSavedListLoadFeedback();
    this.cartAction = undefined;
    this.cartStep = "list";
    this.deployTypedConfirmation = "";
    this.deps.setStatusMessage("Cleared cart for active org.");
  }

  openMetadataCart() {
    this.isCartOpen = true;
    this.clearSavedListLoadFeedback();
    if (!this.activeOrgStagedItems.length) {
      this.cartStep = "list";
      this.cartAction = undefined;
    }
  }

  closeMetadataCart() {
    this.isCartOpen = false;
    this.clearSavedListLoadFeedback();
    if (this.isRunningDeploy) {
      return;
    }
    if (this.cartStep !== "result") {
      this.deployTypedConfirmation = "";
      this.cartAction = undefined;
    }
  }

  finishMetadataCartWorkflow() {
    if (this.isRunningDeploy) {
      return;
    }

    this.isCartOpen = false;
    this.resetCartWorkflowState();
  }

  resetCartWorkflowState() {
    if (this.isRunningDeploy) {
      return;
    }
    this.deps.orgMetadata.invalidate("compare");
    this.cartStep = "list";
    this.cartAction = undefined;
    this.runMode = "validate";
    this.deployTypedConfirmation = "";
    this.lastDeployResult = undefined;
    this.validationContext = undefined;
    this.deployProgressPercent = 0;
    this.deployProgressMessage = "";
    this.compareTargetUsername = undefined;
    this.compareResults = [];
    this.isRunningCompare = false;
    this.clearSavedListLoadFeedback();
    if (this.saveListToastTimer) {
      clearTimeout(this.saveListToastTimer);
      this.saveListToastTimer = undefined;
    }
    this.isListSaved = false;
  }

  clearSavedListLoadFeedback() {
    this.deps.orgMetadata.invalidate("saved-list");
    this.lastSkippedSavedListItems = [];
    this.isLoadingSavedList = false;
  }

  setCartStep(step: CartStep) {
    this.cartStep = step;
  }

  selectCompareTarget(username: string) {
    this.compareTargetUsername = username;
  }

  advanceQuirkyMessage() {
    this.quirkyDeployMessageIndex += 1;
  }

  selectCartAction(action: CartAction) {
    if (action === "delete") {
      this.cartAction = action;
      const activeOrg = this.deps.getActiveOrg();
      if (!activeOrg || !this.activeOrgStagedItems.length) {
        this.deps.setStatusMessage("Stage at least one component before deleting.");
      } else {
        this.deps.setStatusMessage("Selected destructive delete for staged metadata.");
      }
      return;
    }

    if (action === "compare") {
      this.cartAction = action;
      this.compareResults = [];
      if (!this.sourceOrgUsername) {
        this.deps.setStatusMessage("Staged metadata must come from exactly one source org.");
        return;
      }
      if (!this.compareTargetUsername && this.compareTargetOptions.length) {
        this.compareTargetUsername = this.compareTargetOptions[0]?.username;
      }
      this.deps.setStatusMessage("Selected cross-org compare for staged metadata.");
      return;
    }

    if (action === "deploy") {
      this.cartAction = action;
      if (!this.sourceOrgUsername) {
        this.deps.setStatusMessage("Staged metadata must come from exactly one source org.");
        return;
      }
      if (!this.compareTargetUsername && this.compareTargetOptions.length) {
        this.compareTargetUsername = this.compareTargetOptions[0]?.username;
      }
      this.deps.setStatusMessage("Selected cross-org deploy for staged metadata.");
      return;
    }

    this.deps.setStatusMessage("Unknown cart action.");
  }

  continueFromCartActions() {
    if (this.cartAction === "delete") {
      this.startDeleteConfirmation(this.runMode);
      return;
    }

    if (this.cartAction === "compare") {
      if (!this.sourceOrgUsername) {
        this.deps.setStatusMessage("Source org is missing. Re-stage metadata and try again.");
        return;
      }
      if (!this.compareTargetUsername) {
        this.deps.setStatusMessage("Select a target org before continuing.");
        return;
      }
      this.cartStep = "confirm";
      this.deps.setStatusMessage("Reviewing cross-org compare request.");
      return;
    }

    if (this.cartAction === "deploy") {
      if (!this.sourceOrgUsername) {
        this.deps.setStatusMessage("Source org is missing. Re-stage metadata and try again.");
        return;
      }
      if (!this.compareTargetUsername) {
        this.deps.setStatusMessage("Select a target org before continuing.");
        return;
      }
      this.cartStep = "confirm";
      this.deps.setStatusMessage("Reviewing cross-org deploy request.");
      return;
    }

    this.deps.setStatusMessage("Select an available action before continuing.");
  }

  startDeleteConfirmation(mode: DeployMode, action: "delete" | "deploy" = "delete") {
    const activeOrg = this.deps.getActiveOrg();
    if (!activeOrg || !this.activeOrgStagedItems.length) {
      this.deps.setStatusMessage("Stage at least one component before deploying.");
      return;
    }

    this.cartAction = action;
    this.deployTypedConfirmation = "";
    this.cartStep = "confirm";
    this.deps.setStatusMessage(
      action === "deploy"
        ? mode === "validate"
          ? "Reviewing cross-org validation preflight."
          : "Reviewing cross-org deploy preflight."
        : mode === "validate"
          ? "Reviewing destructive validation preflight."
          : "Reviewing destructive deploy preflight.",
    );
    this.runMode = mode;
  }

  deployValidatedResult() {
    if (!this.canDeployValidatedResult) {
      this.deps.setStatusMessage("Run a successful validation before deploying.");
      return;
    }

    this.startDeleteConfirmation("deploy");
  }

  deployValidatedCrossOrgResult() {
    if (!this.canDeployValidatedCrossOrgResult) {
      this.deps.setStatusMessage("Run a successful cross-org validation before deploying.");
      return;
    }

    this.startDeleteConfirmation("deploy", "deploy");
  }

  async openDeploymentStatusTargetOrg() {
    const activeOrg = this.deps.getActiveOrg();
    const targetUsername =
      this.lastDeployResult?.target.username ??
      (this.cartAction === "deploy" ? this.compareTargetUsername : activeOrg?.username);
    if (!targetUsername) {
      this.deps.setStatusMessage("No target org available.");
      return;
    }
    try {
      const response = await this.deps.client.openOrg({
        username: targetUsername,
        startPath: DEPLOYMENT_STATUS_START_PATH,
      });
      this.deps.setStatusMessage(response.message);
    } catch (error) {
      this.deps.setStatusMessage(toErrorMessage(error));
    }
  }

  async openSpecificDeploymentStatus() {
    if (!this.lastDeployResult) {
      this.deps.setStatusMessage("No deploy result available.");
      return;
    }
    const deployId = extractDeployJobId(this.lastDeployResult);
    if (!deployId) {
      this.deps.setStatusMessage("Deployment ID unavailable for deep link.");
      return;
    }
    try {
      const response = await this.deps.client.openOrg({
        username: this.lastDeployResult.target.username,
        startPath: `/changemgmt/monitorDeploymentsDetails.apexp?asyncId=${encodeURIComponent(deployId)}`,
      });
      this.deps.setStatusMessage(response.message);
    } catch (error) {
      this.deps.setStatusMessage(toErrorMessage(error));
    }
  }

  /** Records the job apart from the cart, which the user may finish, clear or reuse. */
  keepUnresolvedDeploy(
    result: DestructiveDeployResult | CrossOrgDeployResult | undefined,
    orgUsername: string,
    label: string,
  ) {
    const jobId = result && extractDeployJobId(result);
    if (!result || !jobId) return;
    trackUnresolvedDeploy({ jobId, orgUsername, label, message: result.message });
  }

  async cancelRunningDeploy() {
    const operationId =
      this.activeDeployOperationId ??
      (this.lastDeployResult?.state === "Unknown" ? this.unknownDeployOperationId : undefined);
    const isCrossOrg = this.activeDeployOperationId
      ? this.cartAction === "deploy"
      : this.lastDeployResult !== undefined && "source" in this.lastDeployResult;
    if (!operationId) {
      this.deps.setStatusMessage("No running deploy to cancel.");
      return;
    }
    // Read now: another deploy may replace the result while the request is pending.
    const result = this.activeDeployOperationId ? undefined : this.lastDeployResult;
    const jobId = result && extractDeployJobId(result);
    const job = result && jobId ? { orgUsername: result.target.username, jobId } : undefined;

    try {
      let response: { canceled: boolean; message: string; operationNotFound?: boolean } = isCrossOrg
        ? await this.deps.client.cancelCrossOrgDeploy({ operationId })
        : await this.deps.client.cancelDestructiveDeploy({ operationId });
      // The backend may no longer know the operation, for example after a restart.
      if (response.operationNotFound && job) {
        response = await this.deps.client.cancelDeployJob(job);
      }
      this.deps.setStatusMessage(response.message);
    } catch (error) {
      this.deps.setStatusMessage(toErrorMessage(error));
    }
  }

  saveCurrentCartAsSavedList() {
    const trimmedName = this.saveListName.trim();
    if (!trimmedName) {
      this.deps.setStatusMessage("Enter a list name before saving.");
      return;
    }
    if (!this.activeOrgStagedItems.length) {
      this.deps.setStatusMessage("Stage metadata in the cart before saving a list.");
      return;
    }

    const existing = this.savedMetadataShoppingLists.find(
      (list) => list.name.toLowerCase() === trimmedName.toLowerCase(),
    );
    if (
      existing &&
      !window.confirm(`A saved list named "${existing.name}" already exists. Replace it?`)
    ) {
      this.deps.setStatusMessage("Save cancelled.");
      return;
    }

    const now = new Date().toISOString();
    const items: SavedMetadataShoppingListItem[] = this.activeOrgStagedItems.map((item) => ({
      metadataType: item.metadataType,
      fullName: item.fullName,
    }));
    const nextList: SavedMetadataShoppingList = {
      id: existing?.id ?? crypto.randomUUID(),
      name: trimmedName,
      items,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.savedMetadataShoppingLists = existing
      ? this.savedMetadataShoppingLists.map((list) => (list.id === existing.id ? nextList : list))
      : [nextList, ...this.savedMetadataShoppingLists];

    if (this.saveListToastTimer) {
      clearTimeout(this.saveListToastTimer);
    }
    this.isListSaved = true;
    this.deps.setStatusMessage(`Saved ${items.length} metadata items as "${trimmedName}".`);
    this.saveListToastTimer = setTimeout(() => {
      this.isListSaved = false;
      this.saveListToastTimer = undefined;
    }, 2500);
  }

  async loadSavedShoppingList(listId: string) {
    const activeOrg = this.deps.getActiveOrg();
    if (!activeOrg) {
      this.deps.setStatusMessage("Select an active org before loading a saved list.");
      return;
    }
    const list = this.savedMetadataShoppingLists.find((candidate) => candidate.id === listId);
    if (!list) {
      this.deps.setStatusMessage("Saved list not found.");
      return;
    }
    if (this.isLoadingSavedList) {
      this.deps.setStatusMessage("A saved-list load is already running.");
      return;
    }
    if (this.activeOrgStagedItems.length > 0) {
      const shouldReplace = window.confirm(
        "Current cart has staged items. Replace cart with this saved list?",
      );
      if (!shouldReplace) {
        this.deps.setStatusMessage("Load cancelled.");
        return;
      }
    }

    this.clearSavedListLoadFeedback();
    const request = this.deps.orgMetadata.begin("saved-list", activeOrg.username);
    this.isLoadingSavedList = true;
    this.deps.setStatusMessage(
      `Validating ${list.items.length} saved items against ${activeOrg.alias ?? activeOrg.username}...`,
    );
    try {
      const validation = await this.validateSavedListItemsForOrg(list.items, request.username);
      if (!request.isCurrent()) return;
      const foundItems = validation.found.map(
        ({ item, component }) =>
          ({
            id: toStagedItemId(request.username, item.metadataType, item.fullName),
            orgUsername: request.username,
            metadataType: item.metadataType,
            fullName: item.fullName,
            component,
          }) satisfies StagedItem,
      );
      this.stagedItems = [
        ...this.stagedItems.filter((item) => item.orgUsername !== request.username),
        ...foundItems,
      ];
      this.discardStaleDeployResult();
      this.lastSkippedSavedListItems = validation.missing;
      this.cartAction = undefined;
      this.cartStep = "list";
      this.deployTypedConfirmation = "";

      const summaryParts = [`Loaded ${foundItems.length} items from "${list.name}".`];
      if (validation.missing.length) {
        summaryParts.push(`${validation.missing.length} were not found and were skipped.`);
      }
      if (validation.erroredTypes.length) {
        const erroredCount = validation.erroredTypes.reduce((count, next) => count + next.count, 0);
        summaryParts.push(
          `${erroredCount} could not be validated due to metadata-type lookup errors.`,
        );
      }
      if (this.hasSavedListWriteFailed) summaryParts.push(SAVED_LIST_WRITE_FAILED_MESSAGE);
      this.deps.setStatusMessage(summaryParts.join(" "));
    } finally {
      if (request.isCurrent()) this.isLoadingSavedList = false;
    }
  }

  renameSavedShoppingList(listId: string) {
    const list = this.savedMetadataShoppingLists.find((candidate) => candidate.id === listId);
    if (!list) {
      this.deps.setStatusMessage("Saved list not found.");
      return;
    }
    const nextName = window.prompt("Rename saved list", list.name)?.trim();
    if (!nextName) return;
    if (
      this.savedMetadataShoppingLists.some(
        (candidate) =>
          candidate.id !== list.id && candidate.name.toLowerCase() === nextName.toLowerCase(),
      )
    ) {
      this.deps.setStatusMessage(`A saved list named "${nextName}" already exists.`);
      return;
    }
    const now = new Date().toISOString();
    this.savedMetadataShoppingLists = this.savedMetadataShoppingLists.map((candidate) =>
      candidate.id === list.id ? { ...candidate, name: nextName, updatedAt: now } : candidate,
    );
    this.deps.setStatusMessage(`Renamed saved list to "${nextName}".`);
  }

  deleteSavedShoppingList(listId: string) {
    const list = this.savedMetadataShoppingLists.find((candidate) => candidate.id === listId);
    if (!list) {
      this.deps.setStatusMessage("Saved list not found.");
      return;
    }
    if (!window.confirm(`Delete saved list "${list.name}"?`)) {
      return;
    }
    this.savedMetadataShoppingLists = this.savedMetadataShoppingLists.filter(
      (candidate) => candidate.id !== list.id,
    );
    this.deps.setStatusMessage(`Deleted saved list "${list.name}".`);
  }

  exportSavedShoppingListPackageXml(listId: string) {
    const list = this.savedMetadataShoppingLists.find((candidate) => candidate.id === listId);
    if (!list) {
      this.deps.setStatusMessage("Saved list not found.");
      return;
    }
    const xml = buildPackageXml(
      list.items,
      this.deps.getMetadataApiVersion() ?? DEFAULT_METADATA_API_VERSION,
    );
    const blob = new Blob([xml], { type: "application/xml;charset=utf-8" });
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = href;
    const slugBase = list.name
      .replace(/[^a-z0-9-_]+/gi, "-")
      .replace(/^-+/, "")
      .replace(/-+$/, "")
      .toLowerCase();
    anchor.download = `${slugBase || "saved-list"}.package.xml`;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(href);
    this.deps.setStatusMessage(`Exported "${list.name}" as package.xml.`);
  }

  async importSavedShoppingListPackageXml(file: File) {
    if (!this.deps.getActiveOrg()) {
      this.deps.setStatusMessage("Select an active org before importing package.xml.");
      return;
    }
    const listName = window.prompt("Name for imported shopping list")?.trim();
    if (!listName) {
      this.deps.setStatusMessage("Import cancelled.");
      return;
    }

    try {
      const xml = await file.text();
      const items = parsePackageXml(xml);
      if (!items.length) {
        throw new Error("No metadata members found in package.xml.");
      }
      const now = new Date().toISOString();
      const existing = this.savedMetadataShoppingLists.find(
        (list) => list.name.toLowerCase() === listName.toLowerCase(),
      );
      if (
        existing &&
        !window.confirm(`A saved list named "${existing.name}" already exists. Replace it?`)
      ) {
        this.deps.setStatusMessage("Import cancelled.");
        return;
      }
      const nextList: SavedMetadataShoppingList = {
        id: existing?.id ?? crypto.randomUUID(),
        name: listName,
        items,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      this.savedMetadataShoppingLists = existing
        ? this.savedMetadataShoppingLists.map((list) => (list.id === existing.id ? nextList : list))
        : [nextList, ...this.savedMetadataShoppingLists];

      this.deps.setStatusMessage(`Imported ${items.length} items into saved list "${listName}".`);
      const shouldLoadNow = window.confirm("Load imported list into the current cart now?");
      if (shouldLoadNow) {
        await this.loadSavedShoppingList(nextList.id);
      }
    } catch (error) {
      this.deps.setStatusMessage(
        error instanceof Error
          ? `Import failed: ${error.message}`
          : "Import failed: invalid package.xml.",
      );
    }
  }

  async validateSavedListItemsForOrg(items: SavedMetadataShoppingListItem[], username: string) {
    const found: Array<{
      item: SavedMetadataShoppingListItem;
      component: MetadataComponentSummary;
    }> = [];
    const missing: SavedMetadataShoppingListItem[] = [];
    const erroredTypes: Array<{ metadataType: string; reason: string; count: number }> = [];
    const byType = new Map<string, SavedMetadataShoppingListItem[]>();
    for (const item of items) {
      const existing = byType.get(item.metadataType) ?? [];
      existing.push(item);
      byType.set(item.metadataType, existing);
    }

    const typeEntries = Array.from(byType.entries());
    const results = await Promise.all(
      typeEntries.map(async ([metadataType, typeItems]) => {
        try {
          const response = await this.deps.client.listMetadataComponents({
            target: { username },
            metadataType,
          });
          const byFullName = new Map(
            response.components.map((component) => [component.fullName.toLowerCase(), component]),
          );
          const foundForType: Array<{
            item: SavedMetadataShoppingListItem;
            component: MetadataComponentSummary;
          }> = [];
          const missingForType: SavedMetadataShoppingListItem[] = [];
          for (const item of typeItems) {
            const component = byFullName.get(item.fullName.toLowerCase());
            if (component) {
              foundForType.push({ item, component });
            } else {
              missingForType.push(item);
            }
          }
          return { found: foundForType, missing: missingForType };
        } catch (error) {
          const reason = error instanceof Error ? error.message : "Lookup failed.";
          console.error(`[saved-list-validation] ${metadataType} lookup failed`, error);
          return {
            found: [] as Array<{
              item: SavedMetadataShoppingListItem;
              component: MetadataComponentSummary;
            }>,
            missing: [] as SavedMetadataShoppingListItem[],
            erroredType: { metadataType, reason, count: typeItems.length },
          };
        }
      }),
    );

    for (const result of results) {
      found.push(...result.found);
      missing.push(...result.missing);
      if (result.erroredType) {
        erroredTypes.push(result.erroredType);
      }
    }

    return { found, missing, erroredTypes };
  }

  async runDeleteFromCart() {
    const activeOrg = this.deps.getActiveOrg();
    if (!activeOrg || !this.activeOrgStagedItems.length) {
      return;
    }

    if (this.cartAction === "deploy") {
      await this.runCrossOrgDeployFromCart();
      return;
    }
    if (this.cartAction !== "delete") {
      return;
    }

    if (this.preflightDeployableCount <= 0) {
      this.deps.setStatusMessage("No deployable components. Remove unsupported types and retry.");
      return;
    }

    if (
      this.runMode === "deploy" &&
      this.isProductionLikeTarget &&
      !this.deployTypedConfirmationMatches
    ) {
      this.deps.setStatusMessage("Typed confirmation does not match required phrase.");
      return;
    }

    this.isRunningDeploy = true;
    this.cartStep = "result";
    this.lastDeployResult = undefined;
    this.validationContext = undefined;
    this.deployProgressPercent = 0;
    this.deployProgressMessage = "Preparing deploy...";
    const mode = this.runMode;
    const modeLabel = mode === "validate" ? "validation" : "deploy";
    this.deps.setStatusMessage(`Starting destructive ${modeLabel}.`);
    const context: ValidationContext = {
      action: "delete",
      orgUsername: activeOrg.username,
      targetUsername: activeOrg.username,
      componentSetKey: this.activeComponentSetKey,
    };
    let startedDeploy = false;

    try {
      const started = await this.deps.client.startDestructiveDeploy({
        target: { username: context.targetUsername },
        mode,
        components: this.activeOrgStagedItems.map((item): HitListComponentInput => ({
          metadataType: item.metadataType,
          fullName: item.fullName,
        })),
      });
      startedDeploy = true;
      this.activeDeployOperationId = started.operationId;
      const status = await this.waitForDeployCompletion(started.operationId, false, {
        target: { username: context.targetUsername },
        mode,
        environment: activeOrg.environment,
      });
      this.unknownDeployOperationId = status.status === "unknown" ? started.operationId : undefined;
      if (status.status === "unknown") {
        this.keepUnresolvedDeploy(
          status.result,
          context.targetUsername,
          `Destructive ${modeLabel}`,
        );
      }
      this.lastDeployResult = status.result;
      this.validationContext =
        mode === "validate" && status.result?.state === "Succeeded" ? context : undefined;
      if (status.result) {
        this.applyDeployResult(status.result);
      }
      this.deps.setStatusMessage(status.message);
      this.deployProgressPercent = 100;
      this.deployProgressMessage = status.message;
    } catch (error) {
      this.deps.setStatusMessage(toErrorMessage(error));
    } finally {
      this.activeDeployOperationId = undefined;
      this.isRunningDeploy = false;
      if (startedDeploy && mode === "deploy") this.deps.invalidateOrgCaches(context.targetUsername);
    }
  }

  async runCompareFromCart() {
    const activeOrg = this.deps.getActiveOrg();
    if (
      !activeOrg ||
      !this.sourceOrgUsername ||
      !this.compareTargetUsername ||
      this.cartAction !== "compare"
    ) {
      return;
    }

    const request = this.deps.orgMetadata.begin("compare", this.sourceOrgUsername);
    this.isRunningCompare = true;
    this.cartStep = "result";
    this.compareResults = [];
    this.deps.setStatusMessage("Running cross-org metadata compare.");

    try {
      const response = await this.deps.client.getCrossOrgDiff({
        source: { username: request.username },
        target: { username: this.compareTargetUsername },
        components: this.activeOrgStagedItems.map((item) => ({
          metadataType: item.metadataType,
          fullName: item.fullName,
          fileName: item.component.fileName,
          folder: item.component.folder,
        })),
      });
      if (!request.isCurrent()) return;
      this.compareResults = response.results;
      this.deps.setStatusMessage(
        `Compare complete: ${response.results.length} components evaluated.`,
      );
    } catch (error) {
      if (request.isCurrent()) this.deps.setStatusMessage(toErrorMessage(error));
    } finally {
      if (request.isCurrent()) this.isRunningCompare = false;
    }
  }

  async runCrossOrgDeployFromCart() {
    const activeOrg = this.deps.getActiveOrg();
    if (
      !activeOrg ||
      !this.sourceOrgUsername ||
      !this.compareTargetUsername ||
      this.cartAction !== "deploy"
    ) {
      return;
    }
    if (this.preflightDeployableCount <= 0) {
      this.deps.setStatusMessage("No deployable components. Remove unsupported types and retry.");
      return;
    }
    if (
      this.runMode === "deploy" &&
      this.isCrossTargetProductionLike &&
      !this.deployTypedConfirmationMatches
    ) {
      this.deps.setStatusMessage("Typed confirmation does not match required phrase.");
      return;
    }

    this.isRunningDeploy = true;
    this.cartStep = "result";
    this.lastDeployResult = undefined;
    this.validationContext = undefined;
    this.deployProgressPercent = 0;
    this.deployProgressMessage = "Preparing deploy...";
    const mode = this.runMode;
    const modeLabel = mode === "validate" ? "validation" : "deploy";
    this.deps.setStatusMessage(`Starting cross-org ${modeLabel}.`);
    const context: ValidationContext = {
      action: "deploy",
      orgUsername: this.sourceOrgUsername,
      targetUsername: this.compareTargetUsername,
      componentSetKey: this.activeComponentSetKey,
    };
    const targetEnvironment = this.selectedCrossTargetOrg?.environment ?? "unknown";
    let startedDeploy = false;

    try {
      const started = await this.deps.client.startCrossOrgDeploy({
        source: { username: context.orgUsername },
        target: { username: context.targetUsername },
        mode,
        components: this.activeOrgStagedItems.map((item): HitListComponentInput => ({
          metadataType: item.metadataType,
          fullName: item.fullName,
        })),
      });
      startedDeploy = true;
      this.activeDeployOperationId = started.operationId;
      const status = await this.waitForDeployCompletion(started.operationId, true, {
        source: { username: context.orgUsername },
        target: { username: context.targetUsername },
        mode,
        environment: targetEnvironment,
      });
      this.unknownDeployOperationId = status.status === "unknown" ? started.operationId : undefined;
      if (status.status === "unknown") {
        this.keepUnresolvedDeploy(status.result, context.targetUsername, `Cross-org ${modeLabel}`);
      }
      this.lastDeployResult = status.result;
      this.validationContext =
        mode === "validate" && status.result?.state === "Succeeded" ? context : undefined;
      this.deps.setStatusMessage(status.message);
      this.deployProgressPercent = 100;
      this.deployProgressMessage = status.message;
    } catch (error) {
      this.deps.setStatusMessage(toErrorMessage(error));
    } finally {
      this.activeDeployOperationId = undefined;
      this.isRunningDeploy = false;
      if (startedDeploy && mode === "deploy") this.deps.invalidateOrgCaches(context.targetUsername);
    }
  }

  private async waitForDeployCompletion(
    operationId: string,
    isCrossOrg: false,
    identity: DestructiveDeployIdentity,
  ): Promise<DestructiveDeployStatusResponse>;
  private async waitForDeployCompletion(
    operationId: string,
    isCrossOrg: true,
    identity: CrossOrgDeployIdentity,
  ): Promise<CrossOrgDeployStatusResponse>;
  private async waitForDeployCompletion(
    operationId: string,
    isCrossOrg: boolean,
    identity: DestructiveDeployIdentity | CrossOrgDeployIdentity,
  ): Promise<DestructiveDeployStatusResponse | CrossOrgDeployStatusResponse> {
    let jobId: string | undefined;
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, DEPLOY_STATUS_POLL_INTERVAL_MS));
      let status;
      try {
        status = isCrossOrg
          ? await this.deps.client.getCrossOrgDeployStatus({ operationId })
          : await this.deps.client.getDestructiveDeployStatus({ operationId });
      } catch (error) {
        if (
          error instanceof BackendRequestError &&
          error.status < 500 &&
          ![408, 429].includes(error.status)
        ) {
          // The deploy has started, so losing track of it does not mean it failed.
          return unknownDeployStatus(
            operationId,
            identity,
            jobId,
            this.deployProgressPercent,
            error.message,
          );
        }
        const message = `Deploy status unavailable. Retrying. ${toErrorMessage(error)}`;
        this.deps.setStatusMessage(message);
        this.deployProgressMessage = message;
        continue;
      }
      jobId = status.jobId ?? jobId;
      this.quirkyDeployMessageIndex += 1;
      const baseMessage = status.message;

      if (status.status === "running" && this.quirkyDeployMessageIndex % 4 === 0) {
        const quirky =
          quirkyDeployMessages[this.quirkyDeployMessageIndex % quirkyDeployMessages.length];
        this.deps.setStatusMessage(`${baseMessage} - ${quirky}`);
      } else {
        this.deps.setStatusMessage(baseMessage);
      }
      this.deployProgressPercent = status.percentComplete;
      this.deployProgressMessage = baseMessage;

      if (
        status.status === "succeeded" ||
        status.status === "failed" ||
        status.status === "canceled" ||
        status.status === "unknown"
      ) {
        return status;
      }
    }
  }

  applyDeployResult(result: DestructiveDeployResult) {
    // A failed deploy rolls back on error, so nothing was applied and every item stays staged.
    if (result.mode === "validate" || !result.success) {
      return;
    }

    const skippedKeys = new Set(
      result.skipped.map((item) =>
        toStagedItemId(result.target.username, item.metadataType, item.fullName),
      ),
    );
    this.stagedItems = this.stagedItems.filter((item) => {
      if (item.orgUsername !== result.target.username) {
        return true;
      }
      return skippedKeys.has(item.id);
    });
  }
}

function isStoredStagedItem(value: unknown): value is StagedItem {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<StagedItem>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.orgUsername === "string" &&
    typeof candidate.metadataType === "string" &&
    typeof candidate.fullName === "string" &&
    !!candidate.component &&
    typeof candidate.component === "object"
  );
}

type DestructiveDeployIdentity = Pick<DestructiveDeployResult, "target" | "mode" | "environment">;
type CrossOrgDeployIdentity = Pick<
  CrossOrgDeployResult,
  "source" | "target" | "mode" | "environment"
>;

/** Stands in for the status of a started deploy that the backend can no longer report. */
function unknownDeployStatus<TIdentity extends DestructiveDeployIdentity | CrossOrgDeployIdentity>(
  operationId: string,
  identity: TIdentity,
  jobId: string | undefined,
  percentComplete: number,
  reason: string,
) {
  const job = jobId ? ` (job ${jobId})` : "";
  const message = `Deploy status is unknown: ${reason}${job}. The deploy may still be running or may have completed. Check Deployment Status in the org before retrying.`;
  return {
    operationId,
    status: "unknown" as const,
    percentComplete,
    message,
    jobId,
    result: {
      ...identity,
      success: false,
      state: "Unknown" as const,
      message,
      skipped: [],
      failed: [],
      rawResult: jobId ? { id: jobId } : undefined,
    },
  };
}

function extractDeployJobId(
  result: DestructiveDeployResult | CrossOrgDeployResult,
): string | undefined {
  const candidate =
    result.rawResult && typeof result.rawResult === "object"
      ? (result.rawResult as Record<string, unknown>).id
      : undefined;
  if (typeof candidate !== "string") return undefined;
  const normalized = candidate.trim();
  return /^0Af[a-zA-Z0-9]{12,15}$/.test(normalized) ? normalized : undefined;
}
