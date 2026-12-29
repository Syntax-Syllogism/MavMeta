<script lang="ts">
  import { onDestroy, untrack } from "svelte";
  import { backendClient } from "../backend/backend-client";
  import { isProductionLike, type OrgSummary } from "../../shared/org";
  import { getDeployConfirmationPhrase } from "../deploy/deploy-view-model";
  import type { LwcBundleSummary, LwcCompileError } from "../../shared/lwc";
  import { clearLwcCaches, onOrgInvalidated, orgCacheGeneration } from "../org-caches";
  import { findBlockingDeploy, unresolvedDeploys } from "../deploy/unresolved-deploys";
  import { lwcBundleListCache } from "./lwc-cache";
  import {
    findLwcDraft,
    lwcDraftKey,
    lwcDrafts,
    rebaseDraft,
    withSavedSources,
    type LwcDraft,
  } from "./lwc-drafts";
  import {
    isLwcSavePending,
    onLwcSaveSettled,
    pendingLwcSaves,
    savedBaseline,
    saveLwcBundle,
    type LwcSaveEvent,
  } from "./lwc-saves";
  import {
    computeDirtyFiles,
    inferLanguageFromPath,
    sortBundleFiles,
    type LwcEditorFile,
  } from "./lwc-view-model";
  import BundleList from "./BundleList.svelte";
  import FileTabs from "./FileTabs.svelte";
  import CodeEditor from "./CodeEditor.svelte";
  import DeployStatusDrawer from "./DeployStatusDrawer.svelte";
  import ConflictModal from "./ConflictModal.svelte";

  type DeployOutcome =
    | { kind: "success"; durationMs: number }
    | { kind: "error"; errors: LwcCompileError[] }
    | { kind: "idle" };

  type Props = {
    activeOrg: OrgSummary | undefined;
    /** Called after a save changes the org, so other cached views can be invalidated. */
    onSaved?: (username: string) => void;
  };

  let { activeOrg, onSaved }: Props = $props();

  let bundles = $state<LwcBundleSummary[]>([]);
  let isLoadingBundles = $state(false);
  let selectedBundle = $state<LwcBundleSummary | undefined>();
  let loadedFiles = $state<LwcEditorFile[]>([]);
  let loadedLastModifiedDate = $state<string | undefined>();
  let isLoadingBundle = $state(false);
  let currentSources = $state<Map<string, string>>(new Map());
  let activeFilePath = $state<string | undefined>();
  let deployOutcome = $state<DeployOutcome>({ kind: "idle" });
  let conflictData = $state<
    { currentLastModifiedDate: string; changedFiles: string[] } | undefined
  >();
  let statusMessage = $state("");
  let isDirtyGuardOpen = $state(false);
  let pendingBundleSwitch = $state<LwcBundleSummary | undefined>();
  let typedConfirmation = $state("");
  let currentUsername: string | undefined;
  let isDestroyed = false;
  let bundleListRequestId = 0;
  let bundleRequestId = 0;
  // Advances when a save of the open bundle starts or settles.
  let saveGeneration = 0;

  const sortedFiles = $derived(sortBundleFiles(loadedFiles));
  const dirtyFiles = $derived(computeDirtyFiles(loadedFiles, currentSources));
  const hasDirty = $derived(dirtyFiles.length > 0);
  const activeFile = $derived(loadedFiles.find((f) => f.filePath === activeFilePath));
  const activeSource = $derived(
    activeFilePath !== undefined ? (currentSources.get(activeFilePath) ?? "") : "",
  );
  const activeLanguage = $derived(
    activeFilePath ? inferLanguageFromPath(activeFilePath) : ("unknown" as const),
  );
  const isDeploying = $derived(
    !!activeOrg &&
      !!selectedBundle &&
      $pendingLwcSaves.has(lwcDraftKey(activeOrg.username, selectedBundle.id)),
  );
  // An earlier save of this bundle that Salesforce may still be applying.
  const blockingDeploy = $derived(
    activeOrg && selectedBundle
      ? findBlockingDeploy($unresolvedDeploys, activeOrg.username, selectedBundle.id)
      : undefined,
  );
  const shownOutcome = $derived(
    blockingDeploy
      ? {
          kind: "unknown" as const,
          jobId: blockingDeploy.jobId,
          message: blockingDeploy.message,
        }
      : deployOutcome,
  );
  const activeOrgLabel = $derived(activeOrg?.alias ?? activeOrg?.username ?? "No active org");
  // Set only where a save has to be confirmed by typing the org label.
  const confirmPhrase = $derived(
    isProductionLike(activeOrg)
      ? getDeployConfirmationPhrase(activeOrg?.alias ?? activeOrg?.username)
      : undefined,
  );
  const isConfirmed = $derived(confirmPhrase === undefined || typedConfirmation === confirmPhrase);
  const canDeploy = $derived(
    hasDirty && !isDeploying && !blockingDeploy && !!selectedBundle && isConfirmed,
  );

  $effect(() => {
    const username = activeOrg?.username;
    untrack(() => switchOrg(username));
  });

  // A slower Metadata-API save should not feel like a hang.
  $effect(() => {
    if (!isDeploying) return;
    const timer = setTimeout(() => {
      statusMessage = "Still deploying… this can take a little longer.";
    }, 4500);
    return () => clearTimeout(timer);
  });

  const unsubscribeSaves = onLwcSaveSettled(applySave);
  const unsubscribeInvalidation = onOrgInvalidated(reloadAfterInvalidation);
  onDestroy(() => {
    isDestroyed = true;
    unsubscribeSaves();
    unsubscribeInvalidation();
  });

  /**
   * Whether loading over the open bundle would lose work. An unsettled save keeps
   * its draft even while the editor matches the old baseline.
   */
  function holdsEdits(): boolean {
    if (hasDirty || isDeploying) return true;
    if (!activeOrg || !selectedBundle) return false;
    return lwcDrafts.has(lwcDraftKey(activeOrg.username, selectedBundle.id));
  }

  /** Reloads what is on screen. A bundle holding edits is left as it is. */
  function reloadAfterInvalidation(username: string) {
    if (username !== activeOrg?.username) return;
    bundles = [];
    void loadBundles(username, true);
    if (selectedBundle && !holdsEdits()) void selectBundle(selectedBundle);
  }

  function switchOrg(username: string | undefined) {
    if (username === currentUsername) return;
    currentUsername = username;
    typedConfirmation = "";
    bundleListRequestId++;
    bundleRequestId++;
    isLoadingBundles = false;
    isLoadingBundle = false;
    isDirtyGuardOpen = false;
    pendingBundleSwitch = undefined;
    bundles = [];
    selectedBundle = undefined;
    loadedFiles = [];
    loadedLastModifiedDate = undefined;
    currentSources = new Map();
    activeFilePath = undefined;
    deployOutcome = { kind: "idle" };
    conflictData = undefined;
    statusMessage = "";

    if (!username) return;
    void loadBundles(username);
    const draft = findLwcDraft(username);
    if (draft) restoreDraft(draft);
  }

  function restoreDraft(draft: LwcDraft) {
    selectedBundle = draft.bundle;
    loadedFiles = draft.files;
    loadedLastModifiedDate = draft.lastModifiedDate;
    currentSources = new Map(draft.sources);
    activeFilePath = computeDirtyFiles(draft.files, draft.sources)[0];
  }

  /** Mirrors the open bundle's unsaved edits into the draft store. */
  function syncDraft() {
    if (!currentUsername || !selectedBundle) return;
    const key = lwcDraftKey(currentUsername, selectedBundle.id);
    // While a save is unsettled the baseline may move, so edits that match the old one stay.
    const unsettled =
      isLwcSavePending(key) ||
      !!findBlockingDeploy($unresolvedDeploys, currentUsername, selectedBundle.id);
    if (!unsettled && computeDirtyFiles(loadedFiles, currentSources).length === 0) {
      lwcDrafts.delete(key);
      return;
    }
    lwcDrafts.set(key, {
      bundle: selectedBundle,
      files: loadedFiles,
      lastModifiedDate: loadedLastModifiedDate,
      sources: currentSources,
    });
  }

  function discardDraft() {
    if (currentUsername && selectedBundle) {
      lwcDrafts.delete(lwcDraftKey(currentUsername, selectedBundle.id));
    }
  }

  async function loadBundles(orgUsername: string, quiet = false): Promise<void> {
    const requestId = ++bundleListRequestId;
    const isCurrent = () =>
      requestId === bundleListRequestId && activeOrg?.username === orgUsername;
    const cached = lwcBundleListCache.get(orgUsername);
    if (cached) {
      bundles = cached;
      isLoadingBundles = false;
      if (!quiet) statusMessage = `${cached.length} bundles loaded from cache.`;
      return;
    }

    const generation = orgCacheGeneration(orgUsername);
    isLoadingBundles = true;
    if (!quiet) statusMessage = "Loading LWC bundles...";
    try {
      const result = await backendClient.listLwcBundles({ orgUsername });
      if (!isCurrent()) return;
      // The org changed while this was in flight, so the answer is already stale.
      if (generation !== orgCacheGeneration(orgUsername)) return loadBundles(orgUsername, quiet);
      bundles = result.bundles;
      lwcBundleListCache.set(orgUsername, result.bundles);
      if (!quiet) statusMessage = `${result.bundles.length} bundles loaded.`;
    } catch (error) {
      if (isCurrent()) statusMessage = toErrorMessage(error);
    } finally {
      if (isCurrent()) isLoadingBundles = false;
    }
  }

  async function refresh() {
    const username = activeOrg?.username;
    if (!username) return;
    clearLwcCaches(username);
    // An edited bundle stays open as it is; reloading it would discard the edits.
    const keptBundle = holdsEdits() ? selectedBundle : undefined;
    if (selectedBundle && !keptBundle) void selectBundle(selectedBundle);
    await loadBundles(username);
    if (keptBundle && activeOrg?.username === username) {
      statusMessage = `Bundle list refreshed. Unsaved edits to ${keptBundle.developerName} were kept.`;
    }
  }

  function requestBundleSelect(bundle: LwcBundleSummary) {
    if (holdsEdits()) {
      pendingBundleSwitch = bundle;
      isDirtyGuardOpen = true;
      return;
    }
    void selectBundle(bundle);
  }

  function confirmBundleSwitch() {
    const bundle = pendingBundleSwitch;
    pendingBundleSwitch = undefined;
    isDirtyGuardOpen = false;
    if (bundle) {
      discardDraft();
      void selectBundle(bundle);
    }
  }

  function cancelBundleSwitch() {
    pendingBundleSwitch = undefined;
    isDirtyGuardOpen = false;
  }

  async function selectBundle(bundle: LwcBundleSummary): Promise<void> {
    if (!activeOrg) return;

    if (selectedBundle?.id !== bundle.id) typedConfirmation = "";
    selectedBundle = bundle;
    loadedFiles = [];
    currentSources = new Map();
    activeFilePath = undefined;
    deployOutcome = { kind: "idle" };
    conflictData = undefined;

    isLoadingBundle = true;
    statusMessage = `Loading ${bundle.developerName}...`;

    const requestId = ++bundleRequestId;
    const requestedOrg = activeOrg.username;
    const isCurrent = () => requestId === bundleRequestId && activeOrg?.username === requestedOrg;
    const generation = orgCacheGeneration(requestedOrg);

    try {
      const result = await backendClient.getLwcBundle({
        orgUsername: requestedOrg,
        bundleId: bundle.id,
      });

      if (!isCurrent()) return;
      if (generation !== orgCacheGeneration(requestedOrg)) return selectBundle(bundle);

      // A fresh load replaces any draft left over from an unsettled save.
      lwcDrafts.delete(lwcDraftKey(requestedOrg, bundle.id));
      loadedFiles = result.files;
      loadedLastModifiedDate = result.bundle.lastModifiedDate;

      const sources = new Map<string, string>();
      for (const file of result.files) {
        sources.set(file.filePath, file.source);
      }
      currentSources = sources;

      if (result.files.length > 0) {
        activeFilePath = result.files[0].filePath;
      }

      statusMessage = `Loaded ${bundle.developerName} (${result.files.length} files).`;
    } catch (error) {
      if (isCurrent()) statusMessage = toErrorMessage(error);
    } finally {
      if (isCurrent()) isLoadingBundle = false;
    }
  }

  function handleFileChange(filePath: string, source: string) {
    if (currentSources.get(filePath) === source) return;
    const updated = new Map(currentSources);
    updated.set(filePath, source);
    currentSources = updated;
    syncDraft();
  }

  function handleEditorChange(source: string) {
    if (activeFilePath) {
      handleFileChange(activeFilePath, source);
    }
  }

  async function deploy(force = false) {
    if (!activeOrg || !selectedBundle || !loadedLastModifiedDate) return;
    if (isDeploying || blockingDeploy || !isConfirmed) return;

    // `force` only skips the conflict check; it never widens what is sent.
    const filesToDeploy = loadedFiles
      .filter((f) => dirtyFiles.includes(f.filePath))
      .map((f) => ({ path: f.filePath, source: currentSources.get(f.filePath) ?? f.source }));

    if (!filesToDeploy.length) {
      statusMessage = "No dirty files to deploy.";
      return;
    }

    conflictData = undefined;
    // Each save is confirmed on its own.
    typedConfirmation = "";
    statusMessage = "Deploying to org...";
    saveGeneration++;
    await saveLwcBundle(
      selectedBundle.developerName,
      {
        orgUsername: activeOrg.username,
        bundleId: selectedBundle.id,
        files: filesToDeploy,
        expectedLastModifiedDate: loadedLastModifiedDate,
        force,
      },
      onSaved,
    );
  }

  /** Applies a settled save, whichever instance started it, to the open editor. */
  function applySave(event: LwcSaveEvent) {
    if (
      activeOrg?.username !== event.orgUsername ||
      selectedBundle?.id !== event.bundleId ||
      loadedFiles.length === 0
    ) {
      return;
    }
    saveGeneration++;
    if (event.reconciled) {
      applyReconciliation(event);
      return;
    }
    const result = event.result;
    if (!result) {
      statusMessage = event.error;
      return;
    }

    if (result.status === "success") {
      const baseline = savedBaseline(event, result.newLastModifiedDate);
      loadedLastModifiedDate = baseline;
      // Sync the snapshot with what was deployed; edits made meanwhile stay dirty.
      loadedFiles = withSavedSources(loadedFiles, event.files, baseline);
      syncDraft();
      if (event.force) void followOrgAfterOverwrite(event.orgUsername, event.bundleId);
      deployOutcome = { kind: "success", durationMs: result.durationMs };
      statusMessage = `Deployed ${event.bundleName} in ${result.durationMs}ms.`;
    } else if (result.status === "error") {
      deployOutcome = { kind: "error", errors: result.errors };
      statusMessage = `Deploy failed: ${result.errors.length} error${result.errors.length !== 1 ? "s" : ""}.`;
    } else if (result.status === "unknown") {
      deployOutcome = { kind: "idle" };
      statusMessage = "Save status unknown. Check or cancel the job before saving again.";
    } else {
      conflictData = {
        currentLastModifiedDate: result.currentLastModifiedDate,
        changedFiles: result.changedFiles,
      };
      statusMessage = "Deploy conflict — org was modified after you loaded this bundle.";
    }
  }

  function applyReconciliation(event: LwcSaveEvent & { reconciled: object }) {
    if (loadedLastModifiedDate !== event.expectedLastModifiedDate) return;
    const { draft, conflicts } = event.reconciled;
    showDraft(draft);
    statusMessage = `Confirmed the earlier save of ${event.bundleName}.`;
    if (conflicts.length) {
      const names = conflicts.map((path) => path.split("/").pop()).join(", ");
      statusMessage += ` The org also changed ${names}. Your edits are kept, and the next save will report a conflict.`;
    }
  }

  /** Replaces the open bundle with a rebased draft, staying on the same file. */
  function showDraft(draft: LwcDraft) {
    const shownPath = activeFilePath;
    restoreDraft(draft);
    if (draft.sources.has(shownPath ?? "")) activeFilePath = shownPath;
    else activeFilePath ??= draft.files[0]?.filePath;
  }

  /**
   * A forced save sends only edited files, so the rest may be older than the
   * org's. Takes the org's version of those and moves the baseline with them.
   */
  async function followOrgAfterOverwrite(orgUsername: string, bundleId: string) {
    const loadId = bundleRequestId;
    const saveId = saveGeneration;
    let current;
    try {
      current = await backendClient.getLwcBundle({ orgUsername, bundleId });
    } catch {
      return; // The old baseline stays, so the next save reports a conflict.
    }
    if (isDestroyed || activeOrg?.username !== orgUsername) return;
    // A load or save begun since this read knows more about the org than it does.
    if (loadId !== bundleRequestId || saveId !== saveGeneration) return;
    if (selectedBundle?.id !== bundleId || loadedFiles.length === 0) return;
    const draft = {
      bundle: selectedBundle,
      files: loadedFiles,
      lastModifiedDate: loadedLastModifiedDate,
      sources: currentSources,
    };
    showDraft(rebaseDraft(draft, [], current).draft);
    syncDraft();
  }

  async function handleConflictOverwrite() {
    conflictData = undefined;
    await deploy(true);
  }

  async function handleConflictReload() {
    conflictData = undefined;
    if (selectedBundle) {
      discardDraft();
      await selectBundle(selectedBundle);
    }
  }

  function handleConflictCancel() {
    conflictData = undefined;
  }

  function revert() {
    if (!selectedBundle) return;
    // There is nothing to revert a removed file to, so it leaves with its edits.
    loadedFiles = loadedFiles.filter((f) => !f.removedFromOrg);
    if (!loadedFiles.some((f) => f.filePath === activeFilePath)) {
      activeFilePath = loadedFiles[0]?.filePath;
    }
    const reverted = new Map<string, string>();
    for (const file of loadedFiles) {
      reverted.set(file.filePath, file.source);
    }
    currentSources = reverted;
    syncDraft();
    statusMessage = "Reverted to loaded version.";
  }

  function toErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : "Request failed.";
  }
</script>

<div class="lwc-playground">
  {#if !activeOrg}
    <div class="playground-empty">
      <p>Select an active org to browse and edit Lightning Web Components.</p>
    </div>
  {:else}
    <div class="playground-panels">
      <div class="bundle-panel panel">
        <div class="panel-header">
          <div>
            <p class="eyebrow">LWC Playground</p>
            <h2>{activeOrgLabel}</h2>
          </div>
          <button
            class="btn btn--ghost"
            type="button"
            aria-label="Refresh bundles"
            onclick={() => void refresh()}
            disabled={isLoadingBundles || isLoadingBundle || isDeploying}
          >
            Refresh
          </button>
        </div>
        <BundleList
          {bundles}
          selectedBundleId={selectedBundle?.id}
          isLoading={isLoadingBundles}
          onSelect={requestBundleSelect}
        />
      </div>

      <div class="editor-panel">
        {#if isLoadingBundle}
          <div class="editor-loading">Loading bundle...</div>
        {:else if !selectedBundle}
          <div class="editor-empty">Select a bundle from the list to start editing.</div>
        {:else if loadedFiles.length === 0}
          <div class="editor-empty">No files found in this bundle.</div>
        {:else}
          <FileTabs
            files={sortedFiles}
            {activeFilePath}
            dirtyPaths={dirtyFiles}
            onSelectFile={(path) => {
              activeFilePath = path;
            }}
          />

          <div class="editor-body">
            {#if activeFile}
              <CodeEditor
                value={activeSource}
                language={activeLanguage}
                onChange={handleEditorChange}
              />
            {/if}
          </div>

          <DeployStatusDrawer outcome={shownOutcome} {isDeploying}>
            {#snippet actions()}
              {#if hasDirty}
                <span class="dirty-indicator">
                  Dirty: {dirtyFiles.map((p) => p.split("/").pop()).join(", ")}
                </span>
              {/if}
              {#if confirmPhrase !== undefined && hasDirty}
                <label class="deploy-confirmation">
                  <span>Type <code>{confirmPhrase}</code> to deploy</span>
                  <input
                    type="text"
                    bind:value={typedConfirmation}
                    placeholder={confirmPhrase}
                    autocomplete="off"
                  />
                </label>
              {/if}
              <button
                class="btn btn--ghost"
                type="button"
                onclick={revert}
                disabled={!hasDirty || isDeploying}
              >
                Revert
              </button>
              <button
                class="btn btn--primary"
                type="button"
                onclick={() => void deploy()}
                disabled={!canDeploy}
              >
                {isDeploying ? "Deploying..." : "Deploy to Org"}
              </button>
            {/snippet}
          </DeployStatusDrawer>
        {/if}
      </div>
    </div>
  {/if}

  {#if statusMessage}
    <div class="playground-status" aria-live="polite">{statusMessage}</div>
  {/if}
</div>

{#if conflictData}
  <ConflictModal
    currentLastModifiedDate={conflictData.currentLastModifiedDate}
    changedFiles={conflictData.changedFiles}
    {confirmPhrase}
    bind:typedConfirmation
    onOverwrite={handleConflictOverwrite}
    onReload={handleConflictReload}
    onCancel={handleConflictCancel}
  />
{/if}

{#if isDirtyGuardOpen}
  <div class="modal-backdrop">
    <div class="modal" role="dialog" aria-modal="true" aria-label="Unsaved changes">
      <p class="eyebrow danger-text">Unsaved Changes</p>
      <h2>You have unsaved edits</h2>
      <p>Switching bundles will discard your local changes to {selectedBundle?.developerName}.</p>
      <div class="modal-actions">
        <button class="btn btn--ghost" type="button" onclick={cancelBundleSwitch}>Cancel</button>
        <button class="btn btn--danger" type="button" onclick={confirmBundleSwitch}>
          Discard & Switch
        </button>
      </div>
    </div>
  </div>
{/if}

<style>
  .lwc-playground {
    display: flex;
    flex-direction: column;
    height: 100%;
    overflow: hidden;
    gap: var(--space-2);
  }

  .playground-empty {
    display: flex;
    align-items: center;
    justify-content: center;
    flex: 1;
    color: var(--color-text-muted);
    font-size: 0.82rem;
  }

  .playground-panels {
    display: grid;
    grid-template-columns: 260px 1fr;
    gap: 1rem;
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }

  .bundle-panel {
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .editor-panel {
    display: flex;
    flex-direction: column;
    overflow: hidden;
    min-width: 0;
    border: 1px solid var(--color-border-subtle);
    background: var(--color-bg-panel);
    border-radius: var(--radius);
    box-shadow: var(--shadow-sm);
  }

  .editor-loading,
  .editor-empty {
    display: flex;
    align-items: center;
    justify-content: center;
    flex: 1;
    color: var(--color-text-muted);
    font-size: 0.82rem;
  }

  .editor-body {
    flex: 1;
    overflow: hidden;
  }

  .dirty-indicator {
    font-size: 0.78rem;
    color: var(--color-warning);
  }

  .deploy-confirmation {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    font-size: 0.78rem;
  }

  .playground-status {
    padding: 6px var(--space-4);
    font-size: 0.78rem;
    border-top: 1px solid var(--color-border-subtle);
    color: var(--color-text-muted);
    flex-shrink: 0;
  }
</style>
