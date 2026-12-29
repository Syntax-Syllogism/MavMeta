<script lang="ts">
  import Fish from "@lucide/svelte/icons/fish";
  import type { CrossOrgDiffResult } from "../../shared/metadata";
  import { CART_WORKFLOW_STEPS, type CartController } from "./cart-controller.svelte";
  import { formatItemCount, hasCompareXml } from "./cart-view-model";
  import DiffViewerModal from "./DiffViewerModal.svelte";
  import {
    getDeployResultId,
    getDeploySuccessCount,
    getFailureMessage,
  } from "../deploy/deploy-view-model";

  let { cart }: { cart: CartController } = $props();

  const isProductionLikeTarget = $derived(
    cart.cartAction === "deploy" ? cart.isCrossTargetProductionLike : cart.isProductionLikeTarget,
  );

  let isRequestingCancel = $state(false);

  async function requestCancel() {
    isRequestingCancel = true;
    try {
      await cart.cancelRunningDeploy();
    } finally {
      isRequestingCancel = false;
    }
  }

  let openDiffResult: CrossOrgDiffResult | null = $state(null);
  let openSavedListMenuRowId = $state<string | null>(null);

  $effect(() => {
    if (!cart.isCartOpen) {
      openDiffResult = null;
    }
  });

  $effect(() => {
    if (!cart.isCartOpen || !cart.isRunningDeploy) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        void cart.cancelRunningDeploy();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  });

  const isCrossOrgDeployAction = $derived(cart.cartAction === "deploy");
  const progressVerb = $derived(
    cart.cartAction === "deploy"
      ? cart.runMode === "validate"
        ? "Validating"
        : "Deploying"
      : cart.runMode === "validate"
        ? "Validating"
        : "Deleting",
  );
  const resultActionLabel = $derived(
    cart.cartAction === "deploy"
      ? cart.runMode === "validate"
        ? "Cross-org validation"
        : "Cross-org deploy"
      : cart.runMode === "validate"
        ? "Destructive validation"
        : "Destructive deploy",
  );
  const runActionLabel = $derived(
    cart.cartAction === "deploy"
      ? cart.runMode === "validate"
        ? "Run Validate"
        : "Confirm & Deploy"
      : cart.runMode === "validate"
        ? "Run Validate"
        : "Confirm & Run",
  );
  const runActionAriaLabel = $derived(
    cart.cartAction === "deploy"
      ? cart.runMode === "validate"
        ? "Run Validate"
        : "Run Deploy"
      : cart.runMode === "validate"
        ? "Run Validate"
        : "Run Delete",
  );
  const groupedCompareResults = $derived.by(() => {
    const grouped = new Map<string, CrossOrgDiffResult[]>();
    for (const result of cart.compareResults) {
      const entries = grouped.get(result.metadataType) ?? [];
      entries.push(result);
      grouped.set(result.metadataType, entries);
    }
    return Array.from(grouped.entries())
      .map(([metadataType, results]) => ({
        metadataType,
        results: results.toSorted((left, right) => left.fullName.localeCompare(right.fullName)),
      }))
      .sort((left, right) => left.metadataType.localeCompare(right.metadataType));
  });
  const compareStateSummary = $derived.by(() => {
    const counts = new Map<string, number>();
    for (const result of cart.compareResults) {
      counts.set(result.state, (counts.get(result.state) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([state, count]) => ({ state, count }))
      .sort((left, right) => left.state.localeCompare(right.state));
  });
  const rawDeployDiagnostics = $derived(
    cart.lastDeployResult?.rawResult
      ? JSON.stringify(cart.lastDeployResult.rawResult, null, 2)
      : undefined,
  );
  const canOpenSpecificDeployment = $derived.by(() => {
    const candidate =
      cart.lastDeployResult?.rawResult && typeof cart.lastDeployResult.rawResult === "object"
        ? (cart.lastDeployResult.rawResult as Record<string, unknown>).id
        : undefined;
    return typeof candidate === "string" && /^0Af[a-zA-Z0-9]{12,15}$/.test(candidate.trim());
  });
  function formatSavedListTimestamp(value: string) {
    const timestamp = Date.parse(value);
    if (Number.isNaN(timestamp)) {
      return "Unknown";
    }
    return new Date(timestamp).toLocaleString();
  }

  function toggleSavedListActionMenu(
    rowId: string,
    menuElement: HTMLDetailsElement,
    event: MouseEvent,
  ) {
    event.preventDefault();
    const shouldOpen = openSavedListMenuRowId !== rowId;
    openSavedListMenuRowId = shouldOpen ? rowId : null;
    const listTable = menuElement.closest(".org-table");
    const actionMenus = listTable?.querySelectorAll<HTMLDetailsElement>("details.action-menu");
    actionMenus?.forEach((actionMenu) => {
      actionMenu.open = actionMenu === menuElement && shouldOpen;
    });
  }
</script>

{#if cart.isCartOpen}
  <div class="modal-backdrop cart-drawer-backdrop">
    <div class="cart-drawer" role="dialog" aria-modal="true" aria-label="Metadata cart workflow">
      <header class="cart-drawer-header">
        <div class="cart-title-row">
          <span class="cart-header-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" focusable="false">
              <path d="M5 5h2l1.2 9.2a2 2 0 0 0 2 1.8h6.7a2 2 0 0 0 1.9-1.4L21 8H8" />
              <circle cx="10" cy="20" r="1.4" />
              <circle cx="18" cy="20" r="1.4" />
            </svg>
          </span>
          <div>
            <h2>{cart.cartTitle}</h2>
            <p>{cart.cartSubtitle}</p>
          </div>
        </div>
        <button
          class="btn btn--ghost btn--icon close-drawer-button"
          type="button"
          onclick={() => cart.closeMetadataCart()}
          aria-label="Close"
        >
          <svg viewBox="0 0 24 24" focusable="false" aria-hidden="true">
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </button>
      </header>

      <nav class="cart-stepper-shell" aria-label="Cart workflow progress">
        <ol class="cart-stepper">
          {#each CART_WORKFLOW_STEPS as workflowStep, index (workflowStep.step)}
            <li
              class:active={index === cart.cartStepIndex}
              class:complete={index < cart.cartStepIndex}
            >
              <span class="step-marker" aria-hidden="true">
                {#if index < cart.cartStepIndex}
                  <svg viewBox="0 0 24 24" focusable="false">
                    <path d="m6 12 4 4 8-8" />
                  </svg>
                {:else}
                  {index + 1}
                {/if}
              </span>
              <span class="step-label">{workflowStep.label}</span>
            </li>
          {/each}
        </ol>
      </nav>

      <section class="cart-drawer-body">
        {#if cart.cartStep === "list"}
          <section class="save-list-feature" aria-label="Save staged metadata list">
            <div class="save-input-group">
              <input
                bind:value={cart.saveListName}
                autocomplete="off"
                placeholder="my saved list"
                aria-label="Saved list name"
              />
              <button
                class="btn btn--primary save-list-button"
                type="button"
                onclick={() => cart.saveCurrentCartAsSavedList()}
                disabled={!cart.saveListName.trim() || cart.isListSaved}
              >
                <svg viewBox="0 0 24 24" focusable="false" aria-hidden="true">
                  <path d="M5 4h12l2 2v14H5z" />
                  <path d="M8 4v6h8V4M8 17h8" />
                </svg>
                {cart.isListSaved ? "Saved" : "Save"}
              </button>
            </div>
            {#if cart.isListSaved}
              <p class="success-text">List saved successfully.</p>
            {/if}
          </section>

          <details class="staged-review saved-lists-details">
            <summary>Saved Lists ({cart.savedMetadataShoppingLists.length})</summary>
            <div class="saved-lists-panel">
              {#if cart.savedMetadataShoppingLists.length}
                <div class="org-table" role="table" aria-label="Saved shopping lists">
                  <div class="org-row saved-list-row table-heading" role="row">
                    <span>Name</span>
                    <span>Items</span>
                    <span>Updated</span>
                    <span></span>
                  </div>
                  {#each cart.savedMetadataShoppingLists as list (list.id)}
                    <div class="org-row saved-list-row" role="row">
                      <span class="component-name-cell" title={list.name}>{list.name}</span>
                      <span>{formatItemCount(list.items.length)}</span>
                      <span title={list.updatedAt}>{formatSavedListTimestamp(list.updatedAt)}</span>
                      <details class="action-menu" open={openSavedListMenuRowId === list.id}>
                        <summary
                          aria-label={`Actions for ${list.name}`}
                          onclick={(event) => {
                            const menuElement = event.currentTarget.parentElement;
                            if (menuElement instanceof HTMLDetailsElement) {
                              toggleSavedListActionMenu(list.id, menuElement, event);
                            }
                          }}
                        >
                          Actions
                        </summary>
                        <div class="action-menu-items">
                          <button
                            type="button"
                            disabled={cart.isLoadingSavedList}
                            onclick={() => {
                              openSavedListMenuRowId = null;
                              cart.loadSavedShoppingList(list.id);
                            }}
                          >
                            Load into cart
                          </button>
                          <button
                            type="button"
                            onclick={() => {
                              openSavedListMenuRowId = null;
                              cart.renameSavedShoppingList(list.id);
                            }}
                          >
                            Rename
                          </button>
                          <button
                            type="button"
                            onclick={() => {
                              openSavedListMenuRowId = null;
                              cart.exportSavedShoppingListPackageXml(list.id);
                            }}
                          >
                            Export package.xml
                          </button>
                          <button
                            class="danger-action"
                            type="button"
                            onclick={() => {
                              openSavedListMenuRowId = null;
                              cart.deleteSavedShoppingList(list.id);
                            }}
                          >
                            Delete
                          </button>
                        </div>
                      </details>
                    </div>
                  {/each}
                </div>
              {:else}
                <div class="empty-state compact-empty">
                  <p>No saved lists yet.</p>
                </div>
              {/if}
              {#if cart.lastSkippedSavedListItems.length}
                <details class="skipped-details">
                  <summary>View {cart.lastSkippedSavedListItems.length} skipped components</summary>
                  <div class="skipped-list">
                    {#each cart.lastSkippedSavedListItems as skipped (`${skipped.metadataType}:${skipped.fullName}`)}
                      <p><code>{skipped.metadataType}:{skipped.fullName}</code></p>
                    {/each}
                  </div>
                </details>
              {/if}
            </div>
          </details>

          <section class="staged-review" aria-label="Items review">
            <div class="review-heading">
              <p class="eyebrow">Items Review</p>
              <div class="review-actions">
                <label class="btn btn--ghost drawer-secondary-action file-import-button">
                  Import package.xml
                  <input
                    type="file"
                    accept=".xml,text/xml,application/xml"
                    style="display: none;"
                    onchange={(event) => {
                      const file = event.currentTarget.files?.[0];
                      if (file) {
                        void cart.importSavedShoppingListPackageXml(file);
                      }
                      event.currentTarget.value = "";
                    }}
                  />
                </label>
                <button
                  class="text-btn--danger"
                  type="button"
                  onclick={() => cart.clearActiveOrgCart()}
                  disabled={!cart.activeOrgStagedItems.length}
                >
                  Clear All
                </button>
              </div>
            </div>

            {#if cart.activeOrgStagedItems.length}
              <div class="staged-list-container">
                {#each cart.stagedItemGroups as group (group.metadataType)}
                  <section class="staged-group" aria-label={`${group.metadataType} staged items`}>
                    <header class="staged-group-header">
                      <span>{group.metadataType}</span>
                      <span>{formatItemCount(group.items.length)}</span>
                    </header>
                    <div class="staged-group-items">
                      {#each group.items as item (item.id)}
                        <div class="staged-item-row">
                          <span class="component-name-cell" title={item.fullName}>
                            {item.fullName}
                          </span>
                          <button
                            class="btn btn--ghost btn--icon remove-action"
                            type="button"
                            onclick={() => cart.removeStagedItem(item.id)}
                            aria-label="Remove"
                          >
                            <svg viewBox="0 0 24 24" focusable="false" aria-hidden="true">
                              <path d="M6 7h12M10 11v6M14 11v6M9 7V4h6v3M8 7l1 13h6l1-13" />
                            </svg>
                          </button>
                        </div>
                      {/each}
                    </div>
                  </section>
                {/each}
              </div>
            {:else}
              <div class="empty-state compact-empty">
                <p>No staged metadata. Stage components from Metadata Explorer first.</p>
              </div>
            {/if}
          </section>
        {:else if cart.cartStep === "actions"}
          <section class="cart-section-heading">
            <p class="eyebrow">Select Target Action</p>
            <p>
              How should MavMeta process these {formatItemCount(cart.activeOrgStagedItems.length)}?
            </p>
          </section>

          <div class="cart-action-grid">
            <button
              class="cart-action-card danger-card"
              class:selected={cart.cartAction === "delete"}
              type="button"
              disabled={!cart.activeOrgStagedItems.length}
              onclick={() => cart.selectCartAction("delete")}
            >
              <span class="action-card-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" focusable="false">
                  <path d="M6 7h12M10 11v6M14 11v6M9 7V4h6v3M8 7l1 13h6l1-13" />
                </svg>
              </span>
              <span class="action-card-content">
                <strong>Delete from org</strong>
                <span>
                  Perform a destructive deployment to permanently remove these components from the
                  active org.
                </span>
              </span>
            </button>

            <button
              class="cart-action-card"
              class:selected={cart.cartAction === "deploy"}
              type="button"
              disabled={!cart.activeOrgStagedItems.length}
              onclick={() => cart.selectCartAction("deploy")}
            >
              <span class="action-card-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" focusable="false">
                  <path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z" />
                  <path d="M12 12 4 7.5M12 12l8-4.5M12 12v9" />
                </svg>
              </span>
              <span class="action-card-content">
                <strong>Deploy to org</strong>
                <span>
                  Deploy these components to a target Salesforce environment. Change set style.
                </span>
              </span>
            </button>

            <button
              class="cart-action-card"
              class:selected={cart.cartAction === "compare"}
              type="button"
              disabled={!cart.activeOrgStagedItems.length}
              onclick={() => cart.selectCartAction("compare")}
            >
              <span class="action-card-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" focusable="false">
                  <path d="M7 7h10M7 17h10M7 7v10M17 7v10" />
                  <path d="m4 10 3-3-3-3M20 14l-3 3 3 3" />
                </svg>
              </span>
              <span class="action-card-content">
                <strong>Compare with org</strong>
                <span>
                  Perform a cross-org diff to see versioning differences for these components.
                </span>
              </span>
            </button>
          </div>
        {:else if cart.cartStep === "confirm" && cart.cartAction === "compare"}
          <section class="destructive-summary">
            <div class="summary-title-row">
              <strong>Compare Summary</strong>
            </div>
            <div class="summary-fields">
              <div>
                <span>Source Org</span>
                <strong>{cart.sourceOrgLabel}</strong>
              </div>
              <div>
                <span>Target Org</span>
                <strong>{cart.compareTargetLabel}</strong>
              </div>
              <div>
                <span>Components</span>
                <strong>{cart.activeOrgStagedItems.length}</strong>
              </div>
            </div>
          </section>
          <section class="confirm-action-selection">
            <p class="eyebrow">Target Org</p>
            <select
              aria-label="Compare target org"
              value={cart.compareTargetUsername}
              onchange={(event) => cart.selectCompareTarget(event.currentTarget.value)}
            >
              {#each cart.compareTargetOptions as org (org.username)}
                <option value={org.username}>{org.alias ?? org.username}</option>
              {/each}
            </select>
          </section>
        {:else if cart.cartStep === "confirm" && cart.cartAction === "deploy"}
          <section class="destructive-summary">
            <div class="summary-title-row">
              <strong>Cross-org deploy summary</strong>
            </div>
            <p>Review source and target orgs before starting this cross-org deploy.</p>
            <div class="summary-fields">
              <div>
                <span>Source Org</span>
                <strong>{cart.sourceOrgLabel}</strong>
              </div>
              <div>
                <span>Target Org</span>
                <strong>{cart.compareTargetLabel}</strong>
              </div>
              <div class="summary-field-compact">
                <span>Components</span>
                <strong>{cart.preflightDeployableCount}</strong>
              </div>
            </div>
          </section>

          <section class="confirm-action-selection">
            <p class="eyebrow">Action Mode</p>
            <div class="segmented">
              <button
                class="toggle-button"
                class:active={cart.runMode === "validate"}
                type="button"
                onclick={() => (cart.runMode = "validate")}
              >
                Validate Only
              </button>
              <button
                class="toggle-button"
                class:active={cart.runMode === "deploy"}
                type="button"
                onclick={() => (cart.runMode = "deploy")}
              >
                Deploy
              </button>
            </div>
          </section>

          <section class="confirm-action-selection">
            <p class="eyebrow">Target Org</p>
            <select
              aria-label="Deploy target org"
              value={cart.compareTargetUsername}
              onchange={(event) => cart.selectCompareTarget(event.currentTarget.value)}
            >
              {#each cart.compareTargetOptions as org (org.username)}
                <option value={org.username}>{org.alias ?? org.username}</option>
              {/each}
            </select>
          </section>

          {#if cart.runMode === "deploy"}
            <section class="confirmation-requirement">
              <div class="summary-title-row warning-title">
                <span>Verify deploy authority</span>
              </div>
              <label class="confirmation-label">
                {#if isProductionLikeTarget}
                  <span class="danger-text">
                    Production-like target. Type the phrase below to authorize deploy.
                  </span>
                {:else}
                  Type the confirmation phrase to authorize deploy.
                {/if}
                <input
                  bind:value={cart.deployTypedConfirmation}
                  autocomplete="off"
                  placeholder={cart.deployConfirmationPhrase}
                />
              </label>
              <p class="muted">Phrase: <code>{cart.deployConfirmationPhrase}</code></p>
              <details class="skipped-details">
                <summary>Preview deploy components ({cart.preflightDeployableCount})</summary>
                <div class="skipped-list">
                  {#each cart.activeOrgStagedItems as item (`${item.metadataType}:${item.fullName}`)}
                    <p><code>{item.metadataType}:{item.fullName}</code></p>
                  {/each}
                </div>
              </details>
            </section>
          {/if}

          {#if cart.preflightSkippedComponents.length}
            <details class="skipped-details">
              <summary>View {cart.preflightSkippedComponents.length} skipped components</summary>
              <div class="skipped-list">
                {#each cart.preflightSkippedComponents as skipped (`${skipped.metadataType}:${skipped.fullName}`)}
                  <p><code>{skipped.metadataType}:{skipped.fullName}</code> - {skipped.reason}</p>
                {/each}
              </div>
            </details>
          {/if}
        {:else if cart.cartStep === "confirm"}
          <section class="destructive-summary">
            <div class="summary-title-row">
              <svg viewBox="0 0 24 24" focusable="false" aria-hidden="true">
                <path d="M12 3 5 6v5c0 4.4 2.9 8.5 7 10 4.1-1.5 7-5.6 7-10V6z" />
                <path d="M12 8v5M12 16h.01" />
              </svg>
              <strong>Final destructive summary</strong>
            </div>
            <p>
              Destructive changes are permanent. Ensure you have backed up your metadata before
              proceeding.
            </p>
            <div class="summary-fields">
              <div>
                <span>Target Org</span>
                <strong>{cart.activeOrgLabel}</strong>
              </div>
              <div class="summary-field-compact">
                <span>Components</span>
                <strong>{cart.preflightDeployableCount}</strong>
              </div>
            </div>
          </section>

          <section class="confirm-action-selection">
            <p class="eyebrow">Action Mode</p>
            <div class="segmented">
              <button
                class="toggle-button"
                class:active={cart.runMode === "validate"}
                type="button"
                onclick={() => (cart.runMode = "validate")}
              >
                Validate Only
              </button>
              <button
                class="toggle-button"
                class:active={cart.runMode === "deploy"}
                type="button"
                onclick={() => (cart.runMode = "deploy")}
              >
                Destructive Delete
              </button>
            </div>
          </section>

          {#if cart.runMode === "deploy"}
            <section class="confirmation-requirement">
              <div class="summary-title-row warning-title">
                <svg viewBox="0 0 24 24" focusable="false" aria-hidden="true">
                  <path d="m12 3 10 18H2z" />
                  <path d="M12 9v5M12 17h.01" />
                </svg>
                <span>Verify org authority</span>
              </div>
              <label class="confirmation-label">
                {#if isProductionLikeTarget}
                  <span class="danger-text">
                    Production target. Type the phrase below to authorize deletion.
                  </span>
                {:else}
                  Type the confirmation phrase to authorize deletion.
                {/if}
                <input
                  bind:value={cart.deployTypedConfirmation}
                  autocomplete="off"
                  placeholder={cart.deployConfirmationPhrase}
                />
              </label>
              <p class="muted">Phrase: <code>{cart.deployConfirmationPhrase}</code></p>
              <details class="skipped-details">
                <summary>Preview deploy components ({cart.preflightDeployableCount})</summary>
                <div class="skipped-list">
                  {#each cart.activeOrgStagedItems as item (`${item.metadataType}:${item.fullName}`)}
                    <p><code>{item.metadataType}:{item.fullName}</code></p>
                  {/each}
                </div>
              </details>
            </section>
          {/if}

          {#if cart.preflightSkippedComponents.length}
            <details class="skipped-details">
              <summary>View {cart.preflightSkippedComponents.length} skipped components</summary>
              <div class="skipped-list">
                {#each cart.preflightSkippedComponents as skipped (`${skipped.metadataType}:${skipped.fullName}`)}
                  <p><code>{skipped.metadataType}:{skipped.fullName}</code> - {skipped.reason}</p>
                {/each}
              </div>
            </details>
          {/if}
        {:else}
          <div class="result-container">
            {#if cart.cartAction === "compare"}
              {#if cart.isRunningCompare}
                <div class="deployment-status-active">
                  <Fish class="rogue-fish-icon" aria-hidden="true" />
                  <h3>Comparing metadata...</h3>
                  <p class="muted quirky-message">{cart.quirkyDeployMessage}</p>
                </div>
              {:else if cart.compareResults.length}
                <div class="deployment-result-summary">
                  <h3>Compare complete</h3>
                  <div class="result-detail-card">
                    <div>
                      <span>Source Org</span>
                      <strong>{cart.sourceOrgLabel}</strong>
                    </div>
                    <div>
                      <span>Target Org</span>
                      <strong>{cart.compareTargetLabel}</strong>
                    </div>
                    <div>
                      <span>Components</span>
                      <strong>{cart.compareResults.length}</strong>
                    </div>
                  </div>
                  <div class="failure-list">
                    {#each compareStateSummary as summary (`${summary.state}:${summary.count}`)}
                      <div class="failure-item">
                        <strong>{summary.state}</strong>
                        <p>{summary.count}</p>
                      </div>
                    {/each}
                  </div>
                  <div class="failure-list">
                    {#each groupedCompareResults as group (group.metadataType)}
                      <div class="failure-item">
                        <strong>{group.metadataType}</strong>
                      </div>
                      {#each group.results as result (`${result.metadataType}:${result.fullName}:${result.fileName ?? ""}`)}
                        <div class="failure-item">
                          <strong>{result.fileName ?? result.fullName}</strong>
                          {#if result.fileName}
                            <p class="muted"><code>{result.fullName}</code></p>
                          {/if}
                          <p>{result.state}</p>
                          {#if hasCompareXml(result.sourceXml) || hasCompareXml(result.targetXml)}
                            <button
                              class="text-link-button view-diff-button"
                              type="button"
                              onclick={() => (openDiffResult = result)}
                            >
                              View diff
                            </button>
                          {/if}
                        </div>
                      {/each}
                    {/each}
                  </div>
                </div>
              {:else}
                <div class="empty-state compact-empty">
                  <p>No compare results yet.</p>
                </div>
              {/if}
            {:else}
              {#if cart.isRunningDeploy}
                <div class="deployment-status-active">
                  <Fish class="rogue-fish-icon" aria-hidden="true" />
                  <h3>{progressVerb} components...</h3>
                  <p class="muted quirky-message">{cart.quirkyDeployMessage}</p>
                  <p class="muted">
                    Operation in progress on {isCrossOrgDeployAction
                      ? cart.compareTargetLabel
                      : cart.activeOrgLabel}
                  </p>

                  <section class="deploy-progress-visual" aria-label="Deploy progress">
                    <div class="deploy-progress-track">
                      <div
                        class="deploy-progress-fill"
                        style={`width: ${cart.deployProgressPercent}%`}
                      ></div>
                    </div>
                    <div class="progress-details">
                      <span>{cart.deployProgressPercent}%</span>
                      <span>{cart.deployProgressMessage}</span>
                    </div>
                  </section>

                  <button
                    class="btn btn--ghost cancel-deploy-button"
                    type="button"
                    onclick={() => cart.cancelRunningDeploy()}
                  >
                    Cancel Operation (Esc)
                  </button>
                  <button
                    class="btn btn--ghost open-target-button"
                    type="button"
                    onclick={() => cart.openDeploymentStatusTargetOrg()}
                  >
                    Open Deployment Status
                  </button>
                  {#if canOpenSpecificDeployment}
                    <button
                      class="btn btn--ghost open-target-button"
                      type="button"
                      onclick={() => cart.openSpecificDeploymentStatus()}
                    >
                      Open This Deployment
                    </button>
                  {/if}
                </div>
              {/if}

              {#if cart.lastDeployResult && !cart.isRunningDeploy}
                <div
                  class="deployment-result-summary"
                  class:success={cart.lastDeployResult.state === "Succeeded"}
                  class:failed={cart.lastDeployResult.state === "Failed"}
                  class:unknown={cart.lastDeployResult.state === "Unknown"}
                >
                  <div class="result-icon-large" aria-hidden="true">
                    {#if cart.lastDeployResult.state === "Succeeded"}
                      <svg viewBox="0 0 24 24" focusable="false">
                        <path d="m6 12 4 4 8-8" />
                      </svg>
                    {:else if cart.lastDeployResult.state === "Unknown"}
                      <svg viewBox="0 0 24 24" focusable="false">
                        <path d="M9 9a3 3 0 1 1 4.5 2.6c-1 .6-1.5 1.2-1.5 2.4M12 18h.01" />
                      </svg>
                    {:else}
                      <svg viewBox="0 0 24 24" focusable="false">
                        <path d="m7 7 10 10M17 7 7 17" />
                      </svg>
                    {/if}
                  </div>
                  <h3>
                    {cart.lastDeployResult.state === "Succeeded"
                      ? "Success"
                      : cart.lastDeployResult.state === "Unknown"
                        ? "Status unknown"
                        : "Failed"}
                  </h3>
                  <p class="result-message">{cart.lastDeployResult.message}</p>

                  <div class="result-detail-card">
                    {#if cart.cartAction === "deploy" && "source" in cart.lastDeployResult}
                      <div>
                        <span>Source Org</span>
                        <strong>{cart.sourceOrgLabel}</strong>
                      </div>
                    {/if}
                    <div>
                      <span>Deployment ID</span>
                      <strong>{getDeployResultId(cart.lastDeployResult)}</strong>
                    </div>
                    <div>
                      <span>Target Org</span>
                      <strong>
                        {cart.cartAction === "deploy"
                          ? cart.compareTargetLabel
                          : cart.activeOrgLabel}
                      </strong>
                    </div>
                    <div>
                      <span>Action</span>
                      <strong>{resultActionLabel}</strong>
                    </div>
                    <div>
                      <span>Success</span>
                      <strong>{getDeploySuccessCount(cart.lastDeployResult)}</strong>
                    </div>
                    <div>
                      <span>Failed</span>
                      <strong>
                        {cart.lastDeployResult.state === "Unknown"
                          ? "n/a"
                          : cart.lastDeployResult.failed.length}
                      </strong>
                    </div>
                    <div>
                      <span>Skipped</span>
                      <strong>{cart.lastDeployResult.skipped.length}</strong>
                    </div>
                  </div>

                  {#if cart.lastDeployResult.failed.length}
                    <div class="failure-details">
                      <p class="eyebrow danger-text">Failure Details</p>
                      <div class="failure-list">
                        {#each cart.lastDeployResult.failed as failure, index (index)}
                          <div class="failure-item">
                            <strong>{failure.metadataType}:{failure.fullName}</strong>
                            <p>{getFailureMessage(failure)}</p>
                          </div>
                        {/each}
                      </div>
                    </div>
                  {/if}

                  {#if rawDeployDiagnostics}
                    <details class="skipped-details">
                      <summary>View raw diagnostics</summary>
                      <div class="skipped-list">
                        <pre>{rawDeployDiagnostics}</pre>
                      </div>
                    </details>
                  {/if}

                  {#if cart.lastDeployResult.state === "Unknown"}
                    <button
                      class="btn btn--ghost cancel-deploy-button"
                      type="button"
                      disabled={isRequestingCancel}
                      onclick={requestCancel}
                    >
                      Request Cancel
                    </button>
                  {/if}
                  <button
                    class="btn btn--ghost open-target-button"
                    type="button"
                    onclick={() => cart.openDeploymentStatusTargetOrg()}
                  >
                    Open Deployment Status
                  </button>
                  {#if canOpenSpecificDeployment}
                    <button
                      class="btn btn--ghost open-target-button"
                      type="button"
                      onclick={() => cart.openSpecificDeploymentStatus()}
                    >
                      Open This Deployment
                    </button>
                  {/if}
                </div>
              {/if}

              {#if !cart.isRunningDeploy && !cart.lastDeployResult}
                <div class="empty-state compact-empty">
                  <p>No operation results yet.</p>
                </div>
              {/if}
            {/if}
          </div>
        {/if}
      </section>

      <footer class="cart-drawer-footer">
        {#if cart.cartStep === "list"}
          <button
            class="btn btn--ghost drawer-secondary-action"
            type="button"
            onclick={() => cart.closeMetadataCart()}
          >
            Cancel
          </button>
          <button
            class="btn btn--primary drawer-primary-action"
            type="button"
            aria-label="Next"
            onclick={() => cart.setCartStep("actions")}
            disabled={!cart.activeOrgStagedItems.length}
          >
            Next Step
          </button>
        {:else if cart.cartStep === "actions"}
          <button
            class="btn btn--ghost drawer-secondary-action"
            type="button"
            aria-label="Back"
            onclick={() => cart.setCartStep("list")}
          >
            Previous Step
          </button>
          <button
            class="btn btn--primary drawer-primary-action"
            type="button"
            aria-label="Next"
            onclick={() => cart.continueFromCartActions()}
            disabled={!cart.cartAction || !cart.activeOrgStagedItems.length}
          >
            Next Step
          </button>
        {:else if cart.cartStep === "confirm"}
          <button
            class="btn btn--ghost drawer-secondary-action"
            type="button"
            aria-label="Back"
            onclick={() => cart.setCartStep("actions")}
          >
            Previous Step
          </button>
          {#if cart.cartAction === "compare"}
            <button
              class="btn btn--primary drawer-primary-action"
              type="button"
              onclick={() => cart.runCompareFromCart()}
              disabled={!cart.compareTargetUsername || cart.isRunningCompare}
            >
              Run Compare
            </button>
          {:else}
            <button
              class="btn btn--primary drawer-primary-action"
              class:btn--danger={cart.cartAction !== "deploy"}
              type="button"
              onclick={() => cart.runDeleteFromCart()}
              disabled={!cart.canRunDeleteAction ||
                (cart.runMode === "deploy" &&
                  isProductionLikeTarget &&
                  !cart.deployTypedConfirmationMatches)}
              aria-label={runActionAriaLabel}
            >
              {runActionLabel}
            </button>
          {/if}
        {:else}
          {#if cart.cartAction === "compare"}
            <button
              class="btn btn--ghost drawer-secondary-action"
              type="button"
              onclick={() => cart.finishMetadataCartWorkflow()}
              disabled={cart.isRunningCompare}
            >
              Finish & Close
            </button>
            <button
              class="btn btn--primary drawer-primary-action"
              type="button"
              onclick={() => cart.runCompareFromCart()}
              disabled={cart.isRunningCompare}
            >
              Retry Compare
            </button>
          {:else if cart.canDeployValidatedResult}
            <button
              class="btn btn--ghost drawer-secondary-action"
              type="button"
              onclick={() => cart.finishMetadataCartWorkflow()}
              disabled={cart.isRunningDeploy}
            >
              Finish & Close
            </button>
            <button
              class="btn btn--primary btn--danger drawer-primary-action"
              type="button"
              onclick={() => cart.deployValidatedResult()}
            >
              Deploy
            </button>
          {:else if cart.canDeployValidatedCrossOrgResult}
            <button
              class="btn btn--ghost drawer-secondary-action"
              type="button"
              onclick={() => cart.finishMetadataCartWorkflow()}
              disabled={cart.isRunningDeploy}
            >
              Finish & Close
            </button>
            <button
              class="btn btn--primary drawer-primary-action"
              type="button"
              onclick={() => cart.deployValidatedCrossOrgResult()}
            >
              Deploy
            </button>
          {:else}
            <button
              class="btn btn--primary drawer-finish-action"
              type="button"
              onclick={() => cart.finishMetadataCartWorkflow()}
              disabled={cart.isRunningDeploy}
            >
              Finish & Close
            </button>
          {/if}
        {/if}
      </footer>
    </div>
  </div>

  {#if openDiffResult}
    <DiffViewerModal
      result={openDiffResult}
      sourceOrgLabel={cart.sourceOrgLabel}
      targetOrgLabel={cart.compareTargetLabel}
      onClose={() => (openDiffResult = null)}
    />
  {/if}
{/if}
