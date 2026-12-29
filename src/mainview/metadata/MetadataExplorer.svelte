<script lang="ts">
  import type { MetadataComponentSummary } from "../../shared/metadata";
  import type { CartController } from "../cart/cart-controller.svelte";
  import type { MetadataExplorerController } from "./metadata-explorer-controller.svelte";
  import {
    formatMetadataDetailValue,
    formatRawMetadata,
    getGroupedComponentDisplayName,
    getMetadataComponentGroupName,
  } from "./metadata-view-model";

  let {
    activeOrg,
    metadata,
    staging,
  }: {
    activeOrg: { alias?: string; username: string } | undefined;
    metadata: MetadataExplorerController;
    staging: Pick<
      CartController,
      "isComponentStaged" | "toggleStagedItem" | "toggleAllStagedItems"
    >;
  } = $props();

  $effect(() => {
    if (metadata.isXmlSectionOpen && metadata.selectedMetadataComponentFullName) {
      metadata.loadComponentSource();
    }
  });

  $effect(() => {
    if (!metadata.isLoadingMetadataComponents) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        metadata.cancelMetadataListing();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  });

  let mdtSortKey = $state<string | null>(null);
  let mdtSortDir = $state<"asc" | "desc">("asc");

  function toggleMdtSort(key: string) {
    if (mdtSortKey === key) {
      mdtSortDir = mdtSortDir === "asc" ? "desc" : "asc";
    } else {
      mdtSortKey = key;
      mdtSortDir = "asc";
    }
  }

  const sortedFilteredComponents = $derived.by(() => {
    if (!mdtSortKey) return metadata.filteredMetadataComponents;
    const k = mdtSortKey as keyof MetadataComponentSummary;
    return [...metadata.filteredMetadataComponents].sort((a, b) => {
      const av = String(a[k] ?? "");
      const bv = String(b[k] ?? "");
      const cmp = av.localeCompare(bv, undefined, { sensitivity: "base" });
      return mdtSortDir === "asc" ? cmp : -cmp;
    });
  });

  const sortedMdtGroups = $derived.by(() => {
    if (!mdtSortKey) return metadata.metadataComponentGroups;
    const k = mdtSortKey as keyof MetadataComponentSummary;
    return metadata.metadataComponentGroups.map((group) => ({
      ...group,
      components: [...group.components].sort((a, b) => {
        const av = String(a[k] ?? "");
        const bv = String(b[k] ?? "");
        const cmp = av.localeCompare(bv, undefined, { sensitivity: "base" });
        return mdtSortDir === "asc" ? cmp : -cmp;
      }),
    }));
  });
</script>

<div class="metadata-explorer">
  <!-- LEFT: metadata types list -->
  <div class="metadata-left panel">
    <div class="panel-header">
      <div>
        <p class="eyebrow">Metadata Discovery</p>
        <h2>Metadata Types</h2>
      </div>
      {#if activeOrg}
        <button
          class="btn btn--ghost btn--compact"
          type="button"
          onclick={() => metadata.loadMetadataTypes(true)}
          disabled={metadata.isLoadingMetadataTypes}
          title="Refresh metadata types from org"
        >
          Refresh
        </button>
      {/if}
    </div>

    {#if activeOrg}
      <div class="metadata-toolbar">
        <label class="filter-input">
          Filter Types
          <input
            bind:value={metadata.metadataTypeFilter}
            autocomplete="off"
            placeholder="ApexClass, CustomObject, Flow..."
          />
        </label>
      </div>
      {#if metadata.isLoadingMetadataTypes}
        <div class="empty-state">
          <h3>Discovering metadata types</h3>
          <p>MavMeta is reading Metadata API describe results for this org.</p>
        </div>
      {:else if metadata.metadataTypesError}
        <div class="empty-state" role="alert">
          <h3>Couldn't load metadata types</h3>
          <p class="danger-text">{metadata.metadataTypesError}</p>
          <button
            class="btn btn--ghost btn--compact"
            type="button"
            onclick={() => metadata.loadMetadataTypes(true)}
          >
            Retry
          </button>
        </div>
      {:else if metadata.metadataTypes.length}
        <div class="metadata-type-explorer">
          <div class="metadata-table" role="table" aria-label="Metadata types">
            <div class="metadata-row table-heading" role="row">
              <span>Type</span>
              <span>API Name</span>
            </div>
            {#each metadata.visibleMetadataTypes as metadataType (metadataType.xmlName)}
              <button
                class="metadata-row-button"
                class:active-row={metadataType.xmlName === metadata.selectedMetadataTypeXmlName}
                type="button"
                onclick={() => {
                  if (
                    metadata.selectedMetadataTypeXmlName === metadataType.xmlName &&
                    metadata.metadataComponents.length > 0
                  ) {
                    return;
                  }
                  metadata.listMetadataComponents(metadataType);
                }}
                disabled={metadata.isLoadingMetadataComponents}
              >
                <span title={metadataType.label}>{metadataType.label}</span>
                <span title={metadataType.xmlName}>{metadataType.xmlName}</span>
              </button>
            {/each}
          </div>
          {#if !metadata.visibleMetadataTypes.length}
            <div class="empty-state">
              <h3>No matching metadata types</h3>
              <p>Adjust the filter to search the discovered type list.</p>
            </div>
          {/if}
        </div>
      {:else if metadata.metadataTargetUsername === activeOrg.username}
        <div class="empty-state">
          <h3>No metadata types returned</h3>
          <p>The Metadata API describe call completed without returning type details.</p>
        </div>
      {:else}
        <div class="empty-state">
          <h3>Ready to discover</h3>
          <p>Discover metadata types for the active org before browsing components.</p>
        </div>
      {/if}
    {:else}
      <div class="empty-state">
        <h3>No active org</h3>
        <p>Select or authenticate an org before discovering metadata.</p>
      </div>
    {/if}
  </div>

  <!-- RIGHT: component explorer -->
  <section
    class="component-explorer"
    class:inspector-expanded={metadata.isMetadataInspectorExpanded &&
      !!metadata.selectedMetadataComponent}
    aria-label="Metadata component explorer"
  >
    {#if metadata.isLoadingMetadataComponents}
      <div class="empty-state">
        <h3>Listing components</h3>
        <p>MavMeta is reading component summaries for the selected metadata type.</p>
      </div>
    {:else if metadata.metadataComponents.length}
      <div class="explorer-inspector-pane">
        <aside class="component-inspector" aria-label="Component details">
          {#if metadata.selectedMetadataComponent}
            <header class="inspector-header">
              <button
                class="inspector-toggle"
                type="button"
                onclick={() =>
                  (metadata.isMetadataInspectorExpanded = !metadata.isMetadataInspectorExpanded)}
                aria-expanded={metadata.isMetadataInspectorExpanded}
              >
                <span class="chevron">{metadata.isMetadataInspectorExpanded ? "▾" : "▸"}</span>
                <div class="inspector-title">
                  <p class="eyebrow">{metadata.selectedMetadataComponent.type}</p>
                  <h3 title={metadata.selectedMetadataComponent.fullName}>
                    {metadata.selectedMetadataComponent.fullName}
                  </h3>
                </div>
              </button>
              <div class="inspector-actions">
                <button
                  class="btn btn--ghost btn--compact"
                  type="button"
                  onclick={() => metadata.listMetadataComponents(undefined, true)}
                  disabled={metadata.isLoadingMetadataComponents}
                  title="Refresh component list from org"
                >
                  Refresh
                </button>
              </div>
            </header>
            {#if metadata.isMetadataInspectorExpanded}
              <div class="inspector-content">
                <dl>
                  <div>
                    <dt>Type</dt>
                    <dd>{metadata.selectedMetadataComponent.type}</dd>
                  </div>
                  <div>
                    <dt>Label</dt>
                    <dd>{formatMetadataDetailValue(metadata.selectedMetadataComponent.label)}</dd>
                  </div>
                  <div>
                    <dt>Developer Name</dt>
                    <dd>
                      {formatMetadataDetailValue(metadata.selectedMetadataComponent.developerName)}
                    </dd>
                  </div>
                  <div>
                    <dt>Group</dt>
                    <dd>{getMetadataComponentGroupName(metadata.selectedMetadataComponent)}</dd>
                  </div>
                  <div>
                    <dt>ID</dt>
                    <dd>{formatMetadataDetailValue(metadata.selectedMetadataComponent.id)}</dd>
                  </div>
                  <div>
                    <dt>Manageable State</dt>
                    <dd>
                      {formatMetadataDetailValue(
                        metadata.selectedMetadataComponent.manageableState,
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>Last Modified By</dt>
                    <dd>
                      {formatMetadataDetailValue(
                        metadata.selectedMetadataComponent.lastModifiedByName,
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>Last Modified Date</dt>
                    <dd>
                      {formatMetadataDetailValue(
                        metadata.selectedMetadataComponent.lastModifiedDate,
                      )}
                    </dd>
                  </div>
                </dl>
                <div class="raw-views">
                  <details class="raw-detail">
                    <summary>Raw JSON</summary>
                    <pre>{formatRawMetadata(metadata.selectedMetadataComponent)}</pre>
                  </details>
                  <details
                    class="raw-detail"
                    open={metadata.isXmlSectionOpen}
                    ontoggle={(e) =>
                      (metadata.isXmlSectionOpen = (e.currentTarget as HTMLDetailsElement).open)}
                  >
                    <summary>View Source</summary>
                    <div class="source-view-container">
                      {#if metadata.isLoadingComponentSource}
                        <div class="placeholder-view">
                          <div class="spinner"></div>
                          <p class="muted">Loading component source...</p>
                        </div>
                      {:else if metadata.componentSourceError}
                        <div class="placeholder-view">
                          <p class="danger-text">{metadata.componentSourceError}</p>
                        </div>
                      {:else if metadata.componentSource}
                        <pre class="source-view"><code>{metadata.componentSource}</code></pre>
                      {:else}
                        <div class="placeholder-view">
                          <p class="muted">Open to load source XML.</p>
                        </div>
                      {/if}
                    </div>
                  </details>
                </div>
              </div>
            {/if}
          {:else}
            <div class="empty-state compact-empty">
              <p>Select a component to inspect details.</p>
              <button
                class="btn btn--ghost btn--compact"
                type="button"
                onclick={() => metadata.listMetadataComponents(undefined, true)}
                disabled={metadata.isLoadingMetadataComponents}
              >
                Refresh List
              </button>
            </div>
          {/if}
        </aside>
      </div>

      <div class="explorer-list-pane">
        <div class="explorer-toolbar">
          <label>
            Filter Components
            <input
              bind:value={metadata.metadataComponentSearch}
              autocomplete="off"
              placeholder="Full name, folder, namespace..."
              disabled={!metadata.metadataComponents.length}
            />
          </label>
        </div>

        {#if metadata.metadataComponentErrors.length}
          <div class="metadata-errors" role="status">
            {#each metadata.metadataComponentErrors as error, i (i)}
              <p>{error}</p>
            {/each}
          </div>
        {/if}

        {#if metadata.shouldGroupMetadataComponents}
          <div class="component-tree" role="tree" aria-label="Metadata components">
            {#each sortedMdtGroups as group (group.name)}
              <section class="component-group">
                <button
                  class="group-toggle"
                  type="button"
                  onclick={() => metadata.toggleMetadataGroup(group.name)}
                  aria-expanded={group.isExpanded}
                >
                  <span title={group.name}>{group.isExpanded ? "▾" : "▸"} {group.name}</span>
                  <strong>{group.components.length}</strong>
                </button>
                {#if group.isExpanded}
                  <div class="component-table" role="table" aria-label={`${group.name} components`}>
                    <div class="component-row table-heading" role="row">
                      <span>
                        <input
                          type="checkbox"
                          title="Select/Deselect all in group"
                          checked={group.components.length > 0 &&
                            group.components.every((c) => staging.isComponentStaged(c, c.type))}
                          indeterminate={group.components.some((c) =>
                            staging.isComponentStaged(c, c.type),
                          ) && !group.components.every((c) => staging.isComponentStaged(c, c.type))}
                          onchange={() =>
                            staging.toggleAllStagedItems(
                              group.components,
                              group.components[0]?.type,
                            )}
                        />
                      </span>
                      <span>
                        <button
                          class="sort-btn"
                          class:sorted={mdtSortKey === "fullName"}
                          onclick={() => toggleMdtSort("fullName")}
                        >
                          Component<span class="sort-arrow" aria-hidden="true">
                            {mdtSortKey === "fullName" ? (mdtSortDir === "asc" ? "▴" : "▾") : "⇅"}
                          </span>
                        </button>
                      </span><span>
                        <button
                          class="sort-btn"
                          class:sorted={mdtSortKey === "lastModifiedByName"}
                          onclick={() => toggleMdtSort("lastModifiedByName")}
                        >
                          Modified By<span class="sort-arrow" aria-hidden="true">
                            {mdtSortKey === "lastModifiedByName"
                              ? mdtSortDir === "asc"
                                ? "▴"
                                : "▾"
                              : "⇅"}
                          </span>
                        </button>
                      </span><span>
                        <button
                          class="sort-btn"
                          class:sorted={mdtSortKey === "lastModifiedDate"}
                          onclick={() => toggleMdtSort("lastModifiedDate")}
                        >
                          Modified Date<span class="sort-arrow" aria-hidden="true">
                            {mdtSortKey === "lastModifiedDate"
                              ? mdtSortDir === "asc"
                                ? "▴"
                                : "▾"
                              : "⇅"}
                          </span>
                        </button>
                      </span><span>Actions</span>
                    </div>
                    {#each group.components as component (component.fullName)}
                      <div
                        class="component-row"
                        class:active-row={component.fullName ===
                          metadata.selectedMetadataComponentFullName}
                        role="row"
                      >
                        <span>
                          <input
                            type="checkbox"
                            title="Select for destructive changeset"
                            checked={staging.isComponentStaged(component, component.type)}
                            onchange={() => staging.toggleStagedItem(component, component.type)}
                          />
                        </span>
                        <span>
                          <button
                            class="component-link"
                            title={component.fullName}
                            type="button"
                            onclick={() => metadata.selectMetadataComponent(component.fullName)}
                          >
                            {getGroupedComponentDisplayName(component, group.name)}
                          </button>
                        </span>
                        <span title={component.lastModifiedByName ?? ""}>
                          {formatMetadataDetailValue(component.lastModifiedByName)}
                        </span>
                        <span title={component.lastModifiedDate ?? ""}>
                          {formatMetadataDetailValue(component.lastModifiedDate)}
                        </span>
                        <span>
                          <button
                            class="inline-action"
                            type="button"
                            onclick={() => staging.toggleStagedItem(component, component.type)}
                          >
                            {staging.isComponentStaged(component, component.type)
                              ? "Unstage"
                              : "Stage"}
                          </button>
                        </span>
                      </div>
                    {/each}
                  </div>
                {/if}
              </section>
            {/each}
          </div>
        {:else}
          <div class="component-tree">
            <div class="component-table" role="table" aria-label="Metadata components">
              <div class="component-row table-heading" role="row">
                <span>
                  <input
                    type="checkbox"
                    title="Select/Deselect all visible components"
                    checked={metadata.filteredMetadataComponents.length > 0 &&
                      metadata.filteredMetadataComponents.every((c) =>
                        staging.isComponentStaged(c, c.type),
                      )}
                    indeterminate={metadata.filteredMetadataComponents.some((c) =>
                      staging.isComponentStaged(c, c.type),
                    ) &&
                      !metadata.filteredMetadataComponents.every((c) =>
                        staging.isComponentStaged(c, c.type),
                      )}
                    onchange={() =>
                      staging.toggleAllStagedItems(
                        metadata.filteredMetadataComponents,
                        metadata.selectedMetadataTypeXmlName,
                      )}
                  />
                </span>
                <span>
                  <button
                    class="sort-btn"
                    class:sorted={mdtSortKey === "fullName"}
                    onclick={() => toggleMdtSort("fullName")}
                  >
                    Component<span class="sort-arrow" aria-hidden="true">
                      {mdtSortKey === "fullName" ? (mdtSortDir === "asc" ? "▴" : "▾") : "⇅"}
                    </span>
                  </button>
                </span><span>
                  <button
                    class="sort-btn"
                    class:sorted={mdtSortKey === "lastModifiedByName"}
                    onclick={() => toggleMdtSort("lastModifiedByName")}
                  >
                    Modified By<span class="sort-arrow" aria-hidden="true">
                      {mdtSortKey === "lastModifiedByName"
                        ? mdtSortDir === "asc"
                          ? "▴"
                          : "▾"
                        : "⇅"}
                    </span>
                  </button>
                </span><span>
                  <button
                    class="sort-btn"
                    class:sorted={mdtSortKey === "lastModifiedDate"}
                    onclick={() => toggleMdtSort("lastModifiedDate")}
                  >
                    Modified Date<span class="sort-arrow" aria-hidden="true">
                      {mdtSortKey === "lastModifiedDate" ? (mdtSortDir === "asc" ? "▴" : "▾") : "⇅"}
                    </span>
                  </button>
                </span><span>Actions</span>
              </div>
              {#each sortedFilteredComponents as component (component.fullName)}
                <div
                  class="component-row"
                  class:active-row={component.fullName ===
                    metadata.selectedMetadataComponentFullName}
                  role="row"
                >
                  <span>
                    <input
                      type="checkbox"
                      title="Select for destructive changeset"
                      checked={staging.isComponentStaged(component, component.type)}
                      onchange={() => staging.toggleStagedItem(component, component.type)}
                    />
                  </span>
                  <span>
                    <button
                      class="component-link"
                      title={component.fullName}
                      type="button"
                      onclick={() => metadata.selectMetadataComponent(component.fullName)}
                    >
                      {component.fullName}
                    </button>
                  </span>
                  <span title={component.lastModifiedByName ?? ""}>
                    {formatMetadataDetailValue(component.lastModifiedByName)}
                  </span>
                  <span title={component.lastModifiedDate ?? ""}>
                    {formatMetadataDetailValue(component.lastModifiedDate)}
                  </span>
                  <span>
                    <button
                      class="inline-action"
                      type="button"
                      onclick={() => staging.toggleStagedItem(component, component.type)}
                    >
                      {staging.isComponentStaged(component, component.type) ? "Unstage" : "Stage"}
                    </button>
                  </span>
                </div>
              {/each}
            </div>
          </div>
        {/if}
      </div>
    {:else if metadata.metadataComponentTargetType && metadata.metadataComponentErrors.length}
      <div class="empty-state" role="alert">
        <h3>Could not list components</h3>
        {#each metadata.metadataComponentErrors as error, i (i)}
          <p>{error}</p>
        {/each}
      </div>
    {:else if metadata.metadataComponentTargetType}
      <div class="empty-state">
        <h3>No components returned</h3>
        <p>The selected type returned no listable components for this org.</p>
      </div>
    {:else}
      <div class="empty-state">
        <h3>Select a type to browse components</h3>
        <p>Click a metadata type row in the list to load its components.</p>
      </div>
    {/if}
  </section>
</div>
