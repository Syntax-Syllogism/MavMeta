<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import Building2 from "@lucide/svelte/icons/building-2";
  import Code2 from "@lucide/svelte/icons/code-2";
  import Layers from "@lucide/svelte/icons/layers";
  import Database from "@lucide/svelte/icons/database";
  import Moon from "@lucide/svelte/icons/moon";
  import Settings from "@lucide/svelte/icons/settings";
  import Sun from "@lucide/svelte/icons/sun";
  import Table2 from "@lucide/svelte/icons/table-2";
  import Terminal from "@lucide/svelte/icons/terminal";

  import AliasModal from "./AliasModal.svelte";
  import CreateScratchOrgModal from "./orgs/CreateScratchOrgModal.svelte";
  import OrgDirectory from "./orgs/OrgDirectory.svelte";
  import ScratchDeleteModal from "./ScratchDeleteModal.svelte";
  import StatusBar from "./StatusBar.svelte";
  import MetadataCartWizard from "./cart/MetadataCartWizard.svelte";
  import {
    CartController,
    COMPARE_QUIRKY_MESSAGE_INTERVAL_MS,
  } from "./cart/cart-controller.svelte";
  import { OrgMetadataLoader } from "./metadata/org-metadata-loader";
  import { backendClient } from "./backend/backend-client";
  import type { OrgListResponse, OrgSummary } from "../shared/org";
  import { toErrorMessage } from "./error-message";
  import { MetadataExplorerController } from "./metadata/metadata-explorer-controller.svelte";
  import MetadataExplorer from "./metadata/MetadataExplorer.svelte";
  import ObjectExplorer from "./objects/ObjectExplorer.svelte";
  import RestExplorer from "./rest/RestExplorer.svelte";
  import SoqlExplorer from "./soql/SoqlExplorer.svelte";
  import LwcPlayground from "./lwc/LwcPlayground.svelte";
  import { clearOrgCaches } from "./org-caches";
  import { onDeployResolved } from "./deploy/unresolved-deploys";
  import UnresolvedDeploys from "./deploy/UnresolvedDeploys.svelte";

  type WorkbenchTool = "Orgs" | "Metadata" | "Objects" | "REST" | "LWC" | "SOQL";

  let orgs = $state<OrgSummary[]>([]);
  let activeOrg = $state<OrgSummary | undefined>();
  let isLoadingOrgs = $state(true);
  let activeAction = $state<string | undefined>();
  let statusMessage = $state("Loading authenticated orgs.");
  let authLoginUrl = $state("https://login.salesforce.com");
  let authAlias = $state("");
  let aliasEditorOrg = $state<OrgSummary | undefined>();
  let aliasDraft = $state("");
  let scratchDeleteOrg = $state<OrgSummary | undefined>();
  let scratchDeleteConfirmed = $state(false);
  let isCreateScratchOrgModalOpen = $state(false);
  let selectedTool = $state<WorkbenchTool>("Orgs");
  let isOrgSwitchAlertOpen = $state(false);
  let pendingOrgToSwitch = $state<OrgSummary | undefined>();
  let soqlHasQuery = $state(false);
  const orgMetadata = new OrgMetadataLoader(backendClient);
  const metadata = new MetadataExplorerController({
    orgMetadata,
    getActiveOrg: () => activeOrg,
    isToolShown: () => selectedTool === "Metadata",
    setStatusMessage: (message) => {
      statusMessage = message;
    },
  });
  const cart = new CartController({
    orgMetadata,
    client: backendClient,
    getActiveOrg: () => activeOrg,
    getOrgs: () => orgs,
    getMetadataApiVersion: () => metadata.metadataApiVersion,
    setStatusMessage: (message) => {
      statusMessage = message;
    },
    invalidateOrgCaches: (username) => invalidateOrgCaches(username),
  });
  const toolNavItems: Array<{
    tool: WorkbenchTool;
    tooltip: string;
    ariaLabel: string;
    icon: typeof Building2;
  }> = [
    { tool: "Orgs", tooltip: "Orgs", ariaLabel: "Environment Explorer", icon: Building2 },
    { tool: "Metadata", tooltip: "Metadata", ariaLabel: "Metadata Explorer", icon: Layers },
    { tool: "Objects", tooltip: "Objects", ariaLabel: "Object Explorer", icon: Table2 },
    { tool: "LWC", tooltip: "LWC", ariaLabel: "LWC Editor", icon: Code2 },
    { tool: "REST", tooltip: "REST", ariaLabel: "REST Explorer", icon: Terminal },
    { tool: "SOQL", tooltip: "SOQL", ariaLabel: "SOQL Explorer", icon: Database },
  ];

  const activeOrgLabel = $derived(activeOrg?.alias ?? activeOrg?.username ?? "No active org");
  const isBusy = $derived(
    activeAction !== undefined ||
      isLoadingOrgs ||
      metadata.isLoadingMetadataTypes ||
      metadata.isLoadingMetadataComponents ||
      cart.isRunningDeploy,
  );
  onMount(() => {
    cart.restoreStagedItemsFromStorage();
    cart.restoreSavedMetadataShoppingLists();
    void loadOrgs();
  });

  $effect(() => {
    cart.persistStagedItems();
  });

  $effect(() => {
    cart.persistSavedMetadataShoppingLists();
  });

  $effect(() => {
    cart.pruneStagedItemsForOrgs();
  });

  $effect(() => {
    if (!cart.isRunningCompare) return;
    const interval = window.setInterval(() => {
      cart.advanceQuirkyMessage();
    }, COMPARE_QUIRKY_MESSAGE_INTERVAL_MS);
    return () => window.clearInterval(interval);
  });

  async function loadOrgs() {
    isLoadingOrgs = true;
    statusMessage = "Loading authenticated orgs.";

    try {
      const response = await backendClient.listOrgs();
      applyOrgList(response);
      statusMessage = response.orgs.length ? "Org list loaded." : "No Salesforce orgs found yet.";
    } catch (error) {
      statusMessage = toErrorMessage(error);
    } finally {
      isLoadingOrgs = false;
    }
  }

  function selectTool(tool: WorkbenchTool) {
    selectedTool = tool;

    if (tool === "Metadata") metadata.showTool();
  }

  async function authOrg() {
    const aliasLabel = authAlias.trim() ? ` as ${authAlias.trim()}` : "";
    statusMessage = `Authorizing ${authLoginUrl}${aliasLabel}...`;
    await runOrgAction("auth-org", async () => {
      const response = await backendClient.authOrg({
        loginUrl: authLoginUrl,
        alias: authAlias.trim() || undefined,
      });
      if (response.org) invalidateOrgCaches(response.org.username);
      statusMessage = response.message;
      authAlias = "";
      await loadOrgs();
    });
  }

  async function openOrg(org: OrgSummary) {
    statusMessage = `Opening ${org.alias ?? org.username} in browser...`;
    await runOrgAction(`open-${org.username}`, async () => {
      const response = await backendClient.openOrg({ username: org.username });
      statusMessage = response.message;
    });
  }

  async function setActiveOrg(org: OrgSummary) {
    if (
      activeOrg &&
      activeOrg.username !== org.username &&
      (cart.activeOrgStagedItems.length > 0 || soqlHasQuery)
    ) {
      pendingOrgToSwitch = org;
      isOrgSwitchAlertOpen = true;
      return;
    }

    await performOrgSwitch(org);
  }

  async function performOrgSwitch(org: OrgSummary) {
    statusMessage = `Switching MavMeta to ${org.alias ?? org.username}...`;
    await runOrgAction(`active-${org.username}`, async () => {
      const response = await backendClient.setActiveOrg({ username: org.username });
      statusMessage = response.message;
      await loadOrgs();
    });
  }

  function confirmOrgSwitch() {
    if (!pendingOrgToSwitch || !activeOrg) {
      return;
    }

    cart.removeStagedItemsForOrg(activeOrg.username);

    const org = pendingOrgToSwitch;
    pendingOrgToSwitch = undefined;
    isOrgSwitchAlertOpen = false;
    void performOrgSwitch(org);
  }

  function cancelOrgSwitch() {
    pendingOrgToSwitch = undefined;
    isOrgSwitchAlertOpen = false;
    statusMessage = "Active org switch cancelled.";
  }

  /** Call after anything that may have changed an org. */
  function invalidateOrgCaches(username: string) {
    orgMetadata.clearCache(username);
    clearOrgCaches(username);
    metadata.handleOrgInvalidated(username);
  }

  onDestroy(onDeployResolved((deploy) => invalidateOrgCaches(deploy.orgUsername)));

  async function refreshOrgStatus(org: OrgSummary) {
    statusMessage = `Refreshing status for ${org.alias ?? org.username}...`;
    await runOrgAction(`refresh-${org.username}`, async () => {
      const response = await backendClient.refreshOrgStatus({
        username: org.username,
      });
      invalidateOrgCaches(org.username);
      statusMessage = response.message;
      await loadOrgs();
    });
  }

  async function reauthOrg(org: OrgSummary) {
    statusMessage = `Reauthorizing ${org.alias ?? org.username} in browser...`;
    await runOrgAction(`reauth-${org.username}`, async () => {
      const response = await backendClient.reauthOrg({
        username: org.username,
      });
      invalidateOrgCaches(org.username);
      statusMessage = response.message;
      await loadOrgs();
    });
  }

  function startAliasEdit(org: OrgSummary) {
    aliasEditorOrg = org;
    aliasDraft = org.alias ?? "";
  }

  function cancelAliasEdit() {
    aliasEditorOrg = undefined;
    aliasDraft = "";
  }

  function startCreateScratchOrg() {
    isCreateScratchOrgModalOpen = true;
  }

  function cancelCreateScratchOrg() {
    isCreateScratchOrgModalOpen = false;
  }

  async function completeCreateScratchOrg(username: string) {
    isCreateScratchOrgModalOpen = false;
    statusMessage = `Scratch org ${username} created.`;
    await loadOrgs();
  }

  async function setCreatedScratchOrgActive(username: string) {
    isCreateScratchOrgModalOpen = false;
    await loadOrgs();
    const org = orgs.find((candidate) => candidate.username === username);
    if (org) {
      await setActiveOrg(org);
    }
  }

  function startScratchDelete(org: OrgSummary) {
    scratchDeleteOrg = org;
    scratchDeleteConfirmed = false;
  }

  function cancelScratchDelete() {
    scratchDeleteOrg = undefined;
    scratchDeleteConfirmed = false;
  }

  async function confirmScratchDelete() {
    const org = scratchDeleteOrg;
    if (!org || !scratchDeleteConfirmed) {
      return;
    }

    statusMessage = `Deleting scratch org ${org.alias ?? org.username}...`;
    await runOrgAction(`delete-${org.username}`, async () => {
      const response = await backendClient.deleteScratchOrg({
        username: org.username,
      });
      statusMessage = response.message;
      cancelScratchDelete();
      await loadOrgs();
    });
  }

  async function saveAlias() {
    const org = aliasEditorOrg;
    const alias = aliasDraft.trim();

    if (!org || !alias) {
      return;
    }

    statusMessage = `Saving alias "${alias}" for ${org.username}...`;
    await runOrgAction(`alias-${org.username}`, async () => {
      const response = await backendClient.setAlias({
        target: { username: org.username },
        alias,
      });
      statusMessage = response.message;
      cancelAliasEdit();
      await loadOrgs();
    });
  }

  async function logoutOrg(org: OrgSummary) {
    const label = org.alias ?? org.username;
    const confirmed = window.confirm(`Remove local auth for ${label}?`);

    if (!confirmed) {
      return;
    }

    statusMessage = `Logging out of ${label}...`;
    await runOrgAction(`logout-${org.username}`, async () => {
      const response = await backendClient.logoutOrg({ username: org.username });
      statusMessage = response.message;
      await loadOrgs();
    });
  }

  async function runOrgAction(actionName: string, action: () => Promise<void>) {
    activeAction = actionName;

    try {
      await action();
    } catch (error) {
      statusMessage = toErrorMessage(error);
    } finally {
      activeAction = undefined;
    }
  }

  function applyOrgList(response: OrgListResponse) {
    const previousActiveUsername = activeOrg?.username;
    orgs = response.orgs;
    activeOrg = response.activeOrg ?? response.orgs.find((org) => org.isDefault);

    if (activeOrg?.username !== previousActiveUsername) {
      cart.handleOrgChange();
      orgMetadata.reset();
      metadata.handleOrgChange();
    }
  }

  function isActionRunning(actionName: string) {
    return activeAction === actionName;
  }

  let isDarkTheme = $state(true);

  onMount(() => {
    const saved = localStorage.getItem("theme");
    if (saved === "light") isDarkTheme = false;
  });

  function toggleTheme() {
    isDarkTheme = !isDarkTheme;
    localStorage.setItem("theme", isDarkTheme ? "dark" : "light");
  }

  function openSettingsPlaceholder() {
    statusMessage = "Settings — coming soon.";
  }
</script>

<main class="app-shell" class:busy={isBusy} class:light-theme={!isDarkTheme}>
  <aside class="sidebar" aria-label="Primary">
    <div class="brand-icon tooltip-trigger" role="img" aria-label="MavMeta — Admin Workbench">
      <span class="brand-mark" aria-hidden="true"></span>
      <span class="nav-tooltip" role="tooltip" aria-hidden="true">MavMeta — Admin Workbench</span>
    </div>

    <nav class="nav-list" aria-label="Workbench tools">
      {#each toolNavItems as item (item.tool)}
        <button
          class="nav-item tooltip-trigger"
          class:active={selectedTool === item.tool}
          type="button"
          aria-label={item.ariaLabel}
          onclick={() => selectTool(item.tool)}
        >
          <item.icon size={20} strokeWidth={1.9} aria-hidden="true" />
          <span class="nav-tooltip" role="tooltip" aria-hidden="true">{item.tooltip}</span>
        </button>
      {/each}
    </nav>

    <div class="rail-utilities">
      <button
        class="nav-item utility-item tooltip-trigger"
        type="button"
        aria-label="Toggle color theme"
        onclick={toggleTheme}
      >
        {#if isDarkTheme}
          <Sun size={20} strokeWidth={1.9} aria-hidden="true" />
        {:else}
          <Moon size={20} strokeWidth={1.9} aria-hidden="true" />
        {/if}
        <span class="nav-tooltip" role="tooltip" aria-hidden="true">
          {isDarkTheme ? "Switch to light mode" : "Switch to dark mode"}
        </span>
      </button>
      <button
        class="nav-item utility-item tooltip-trigger is-disabled"
        type="button"
        aria-label="Settings (coming soon)"
        aria-disabled="true"
        onclick={openSettingsPlaceholder}
      >
        <Settings size={20} strokeWidth={1.9} aria-hidden="true" />
        <span class="nav-tooltip" role="tooltip" aria-hidden="true">Settings — coming soon</span>
      </button>
    </div>
  </aside>

  <section class="workspace">
    <div class="workspace-head">
      <header class="topbar">
        <div class="topbar-info">
          <div class="topbar-meta">
            <p class="eyebrow">MavMeta</p>
            <strong>Admin Workbench</strong>
          </div>
          <span class="topbar-divider" aria-hidden="true"></span>
          <div class="topbar-active-org">
            <p class="eyebrow">Active Org</p>
            <strong>{activeOrgLabel}</strong>
          </div>
        </div>
        <div class="topbar-actions">
          <label class="quick-switcher">
            Switch Org
            <select
              value={activeOrg?.username ?? ""}
              onchange={(event) => {
                const username = event.currentTarget.value;
                const org = orgs.find((candidate) => candidate.username === username);

                if (org) {
                  void setActiveOrg(org);
                }
              }}
              disabled={!orgs.length || activeAction !== undefined}
            >
              <option value="" disabled>No active org</option>
              {#each orgs as org (org.username)}
                <option value={org.username}>
                  {org.alias ?? org.username}
                </option>
              {/each}
            </select>
          </label>
          <button
            class="cart-entry-button"
            class:has-items={cart.activeOrgStagedItems.length > 0}
            type="button"
            onclick={() => cart.openMetadataCart()}
          >
            <span class="cart-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" focusable="false">
                <path d="M5 5h2l1.2 9.2a2 2 0 0 0 2 1.8h6.7a2 2 0 0 0 1.9-1.4L21 8H8" />
                <circle cx="10" cy="20" r="1.4" />
                <circle cx="18" cy="20" r="1.4" />
              </svg>
            </span>
            <span class="cart-label">Metadata Cart</span>
            <span class="cart-count">{cart.activeOrgStagedItems.length}</span>
          </button>
        </div>
      </header>
      <UnresolvedDeploys />
    </div>

    <section class="content-grid" aria-label={`${selectedTool} workspace`}>
      {#if selectedTool === "Orgs"}
        <OrgDirectory
          {orgs}
          {activeOrg}
          {isLoadingOrgs}
          bind:authLoginUrl
          bind:authAlias
          isAuthorizing={isActionRunning("auth-org")}
          {activeAction}
          onRefreshOrgs={loadOrgs}
          onAuthOrg={authOrg}
          onOpenOrg={openOrg}
          onSetActiveOrg={setActiveOrg}
          onRefreshOrgStatus={refreshOrgStatus}
          onReauthOrg={reauthOrg}
          onStartAliasEdit={startAliasEdit}
          onStartScratchDelete={startScratchDelete}
          onLogoutOrg={logoutOrg}
          onStartCreateScratchOrg={startCreateScratchOrg}
        />
      {:else if selectedTool === "Objects"}
        <ObjectExplorer
          {activeOrg}
          onIsChildStaged={(component, metadataType) =>
            cart.isComponentStaged(component, metadataType)}
          onToggleStagedChild={(component, metadataType) =>
            cart.toggleStagedItem(component, metadataType)}
          onToggleAllStagedChildren={(components, metadataType) =>
            cart.toggleAllStagedItems(components, metadataType)}
        />
      {:else if selectedTool === "REST"}
        <RestExplorer {activeOrg} apiVersion={metadata.metadataApiVersion} />
      {:else if selectedTool === "SOQL"}
        <SoqlExplorer {activeOrg} bind:hasSoqlQuery={soqlHasQuery} />
      {:else if selectedTool === "LWC"}
        <LwcPlayground {activeOrg} onSaved={invalidateOrgCaches} />
      {:else if selectedTool === "Metadata"}
        <MetadataExplorer {activeOrg} {metadata} staging={cart} />
      {/if}
    </section>

    <StatusBar {isBusy} {statusMessage} />
  </section>

  {#if aliasEditorOrg}
    <AliasModal
      org={aliasEditorOrg}
      bind:aliasDraft
      isSaving={isActionRunning(`alias-${aliasEditorOrg.username}`)}
      onCancel={cancelAliasEdit}
      onSave={saveAlias}
    />
  {/if}

  {#if scratchDeleteOrg}
    <ScratchDeleteModal
      org={scratchDeleteOrg}
      bind:confirmed={scratchDeleteConfirmed}
      isDeleting={isActionRunning(`delete-${scratchDeleteOrg.username}`)}
      onCancel={cancelScratchDelete}
      onConfirm={confirmScratchDelete}
    />
  {/if}

  {#if isCreateScratchOrgModalOpen}
    <CreateScratchOrgModal
      {orgs}
      onClose={cancelCreateScratchOrg}
      onComplete={completeCreateScratchOrg}
      onSetActive={setCreatedScratchOrgActive}
    />
  {/if}

  {#if isOrgSwitchAlertOpen}
    <div class="modal-backdrop">
      <div
        class="modal warning-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Confirm org switch"
      >
        {#if cart.activeOrgStagedItems.length > 0}
          <div>
            <p class="eyebrow danger-text">Critical Alert</p>
            <h2>Switching active org will empty your cart</h2>
          </div>
          <p>
            Your cart contains <strong>{cart.activeOrgStagedItems.length}</strong> items staged from
            <strong>{activeOrgLabel}</strong>. Switching to
            <strong>{pendingOrgToSwitch?.alias ?? pendingOrgToSwitch?.username}</strong>
            will clear these items.
          </p>
          {#if soqlHasQuery}
            <p>
              Your active SOQL query will also be lost. Copy it before switching if you need it.
            </p>
          {/if}
          <div class="modal-actions">
            <button class="btn btn--ghost" type="button" onclick={cancelOrgSwitch}>Cancel</button>
            <button class="btn btn--danger" type="button" onclick={confirmOrgSwitch}>
              Clear Cart & Switch
            </button>
          </div>
        {:else}
          <div>
            <p class="eyebrow danger-text">Warning</p>
            <h2>Switching org will discard your SOQL query</h2>
          </div>
          <p>
            Your active SOQL query will be lost when switching to
            <strong>{pendingOrgToSwitch?.alias ?? pendingOrgToSwitch?.username}</strong>. Copy the
            query before switching if you want to keep it.
          </p>
          <div class="modal-actions">
            <button class="btn btn--ghost" type="button" onclick={cancelOrgSwitch}>Cancel</button>
            <button class="btn btn--danger" type="button" onclick={confirmOrgSwitch}>
              Switch Org
            </button>
          </div>
        {/if}
      </div>
    </div>
  {/if}

  <MetadataCartWizard {cart} />
</main>
