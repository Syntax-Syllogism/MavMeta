<script lang="ts">
  import { onDestroy, untrack } from "svelte";
  import { onOrgInvalidated } from "../org-caches";
  import { EditorView, basicSetup } from "codemirror";
  import { EditorState } from "@codemirror/state";
  import { sql } from "@codemirror/lang-sql";
  import { autocompletion } from "@codemirror/autocomplete";
  import { oneDark } from "@codemirror/theme-one-dark";
  import { backendClient } from "../backend/backend-client";
  import type { OrgSummary } from "../../shared/org";
  import { type SoqlApiType, type SoqlFieldInfo, type SObjectSummary } from "../../shared/soql";
  import { buildSoql, type SoqlBuilderState, type SoqlFilter } from "./soql-builder";
  import { parseSoqlError } from "./soql-error";
  import { isAggregateQuery, SoqlRunner, type ExportFormat } from "./soql-runner.svelte";
  import { extractSelectedPaths, getPathValue } from "./soql-columns";
  import Toast from "../common/Toast.svelte";

  let {
    activeOrg,
    hasSoqlQuery = $bindable(false),
  }: { activeOrg: OrgSummary | undefined; hasSoqlQuery?: boolean } = $props();

  let api = $state<SoqlApiType>("rest");
  let mode = $state<"builder" | "raw">("builder");
  let sobjects = $state<SObjectSummary[]>([]);
  let fields = $state<SoqlFieldInfo[]>([]);
  let rawSoql = $state("");
  let isUnmounted = false;
  let toastMessage = $state("");
  let toastVisible = $state(false);
  let toastVariant = $state<"info" | "success" | "error">("success");
  let validDismissed = $state(false);
  let lastOrg = $state(untrack(() => activeOrg?.username));
  let fieldSearch = $state("");
  let sobjectSearch = $state("");
  let showSObjectOptions = $state(false);
  let editorHost: HTMLDivElement | undefined = $state();
  let editorView: EditorView | undefined;
  let editorMode = $state<"builder" | "raw">("builder");
  let editorCollapsed = $state(false);
  let filtersCollapsed = $state(false);
  let sortCollapsed = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let describeGlobalRequest = 0;
  let describeObjectRequest = 0;
  let isRefreshing = $state(false);
  let builder = $state<SoqlBuilderState>({
    sobject: "",
    selectedFields: ["Id"],
    filters: [],
    filterLogic: "AND",
  });

  const runner = new SoqlRunner({
    client: backendClient,
    isCurrent: (username) => !isUnmounted && activeOrg?.username === username,
    isProduction: () => isProduction,
    saveFile: triggerDownload,
    saveUrl: clickDownload,
    notify: showToast,
  });

  const effectiveSoql = $derived(mode === "raw" ? rawSoql : buildSoql(builder));
  const isProduction = $derived(activeOrg?.environment === "production");
  const displayedRows = $derived(runner.fullRows.length ? runner.fullRows : runner.previewRows);
  const selectedPaths = $derived(extractSelectedPaths(effectiveSoql));
  const effectiveColumns = $derived(
    selectedPaths.length > 0 && !isAggregateQuery(effectiveSoql)
      ? selectedPaths
      : Array.from(new Set(displayedRows.flatMap((row) => Object.keys(row)))),
  );
  const filteredFields = $derived(
    fields.filter((field) => {
      const search = fieldSearch.trim().toLowerCase();
      if (!search) return true;
      return (
        field.apiName.toLowerCase().includes(search) || field.label.toLowerCase().includes(search)
      );
    }),
  );
  const filterableFields = $derived(fields.filter((field) => field.filterable));
  const sortableFields = $derived(fields.filter((field) => field.sortable));
  const filteredSObjects = $derived(
    sobjects.filter((sobject) => {
      const search = sobjectSearch.trim().toLowerCase();
      if (!search) return true;
      return (
        sobject.apiName.toLowerCase().includes(search) ||
        sobject.label.toLowerCase().includes(search)
      );
    }),
  );
  const editorText = $derived(
    mode === "raw" ? rawSoql : effectiveSoql || "Select an object to generate SOQL.",
  );
  const parsedValidation = $derived(
    runner.validation && runner.validation !== "Valid"
      ? parseSoqlError(runner.validation)
      : undefined,
  );

  $effect(() => {
    if (runner.validation && runner.validation !== "Valid") {
      validDismissed = false;
    }
  });

  let hasLoadedOrg = false;

  $effect(() => {
    const username = activeOrg?.username;
    untrack(() => {
      if (hasLoadedOrg && username === lastOrg) return;
      hasLoadedOrg = true;
      if (username !== lastOrg) {
        lastOrg = username;
        resetToolState();
      }
      if (username) void loadSObjects();
    });
  });

  $effect(() => {
    hasSoqlQuery = effectiveSoql.trim().length > 0;
  });

  $effect(() => {
    if (!builder.sobject) return;
    const match = sobjects.find((entry) => entry.apiName === builder.sobject);
    if (!match) return;
    const next = formatSObjectOption(match);
    if (sobjectSearch !== next) {
      sobjectSearch = next;
    }
  });

  $effect(() => {
    const soql = effectiveSoql.trim();
    const username = activeOrg?.username;

    clearTimeout(timer);
    if (!username || !soql || (mode === "builder" && !builder.sobject)) {
      return;
    }

    timer = setTimeout(() => {
      void runner.validateAndMaybePreview({ username, api, soql });
    }, 1200);

    return () => {
      clearTimeout(timer);
    };
  });

  $effect(() => {
    const host = editorHost;
    const nextMode = mode;
    const doc = editorText;
    if (!host) return;

    if (!editorView || editorMode !== nextMode) {
      createEditorView(host, doc, nextMode === "raw");
      editorMode = nextMode;
      return;
    }

    const current = editorView.state.doc.toString();
    if (current !== doc) {
      editorView.dispatch({ changes: { from: 0, to: current.length, insert: doc } });
    }
  });

  $effect(() => {
    if (editorCollapsed) return;
    const view = editorView;
    if (!view) return;
    requestAnimationFrame(() => view.requestMeasure());
  });

  /** Reloads the describes on screen and drops choices that no longer exist. */
  async function reloadAfterInvalidation(username: string) {
    if (username !== activeOrg?.username) return;
    const sobject = builder.sobject;
    // A field describe requested before now must not repopulate the list.
    describeObjectRequest += 1;
    sobjects = [];
    fields = [];
    if (!(await loadSObjects())) return;
    if (!sobject || builder.sobject !== sobject) return;
    if (!sobjects.some((entry) => entry.apiName === sobject)) {
      await pickSObject("");
      return;
    }
    if (!(await loadFields(sobject))) return;
    const names = new Set(fields.map((field) => field.apiName));
    builder.selectedFields = builder.selectedFields.filter((name) => names.has(name));
    builder.filters = builder.filters.filter((filter) => names.has(filter.field));
    if (builder.orderBy && !names.has(builder.orderBy.field)) builder.orderBy = undefined;
  }

  const unsubscribeInvalidation = onOrgInvalidated(
    (username) => void reloadAfterInvalidation(username),
  );

  onDestroy(() => {
    unsubscribeInvalidation();
    isUnmounted = true;
    clearTimeout(timer);
    editorView?.destroy();
  });

  function resetToolState() {
    runner.reset();
    rawSoql = "";
    mode = "builder";
    fields = [];
    sobjects = [];
    fieldSearch = "";
    sobjectSearch = "";
    showSObjectOptions = false;
    builder = {
      sobject: "",
      selectedFields: ["Id"],
      filters: [],
      filterLogic: "AND",
    };
  }

  async function loadSObjects(forceRefresh = false): Promise<boolean> {
    if (!activeOrg) return false;
    const username = activeOrg.username;
    const queryApi = api;
    const request = ++describeGlobalRequest;
    const isCurrent = () =>
      request === describeGlobalRequest && activeOrg?.username === username && api === queryApi;

    try {
      const response = await backendClient.soqlDescribeGlobal({
        username,
        api: queryApi,
        ...(forceRefresh ? { forceRefresh } : {}),
      });
      if (!isCurrent()) return false;
      sobjects = response.sobjects;
      if (builder.sobject) {
        const selected = response.sobjects.find((entry) => entry.apiName === builder.sobject);
        sobjectSearch = selected ? formatSObjectOption(selected) : "";
      }
      return true;
    } catch (error) {
      if (isCurrent()) {
        runner.actionMessage = error instanceof Error ? error.message : "Failed to load objects.";
      }
      return false;
    }
  }

  async function loadFields(apiName: string): Promise<boolean> {
    if (!activeOrg) return false;
    const username = activeOrg.username;
    const queryApi = api;
    const request = ++describeObjectRequest;
    const isCurrent = () =>
      request === describeObjectRequest &&
      activeOrg?.username === username &&
      api === queryApi &&
      builder.sobject === apiName;

    try {
      const response = await backendClient.soqlDescribeObject({
        username,
        api: queryApi,
        sobject: apiName,
      });
      if (!isCurrent()) return false;
      fields = response.fields;
      return true;
    } catch (error) {
      if (isCurrent()) {
        runner.actionMessage = error instanceof Error ? error.message : "Failed to load fields.";
      }
      return false;
    }
  }

  async function refreshDescribe() {
    if (!activeOrg || isRefreshing) return;
    const username = activeOrg.username;
    const sobject = builder.sobject;
    isRefreshing = true;
    try {
      // The forced object list drops the server's describes for this org, fields included.
      if (!(await loadSObjects(true))) return;
      if (sobject && builder.sobject === sobject && !(await loadFields(sobject))) return;
      if (activeOrg?.username === username)
        runner.actionMessage = "Object and field lists refreshed.";
    } finally {
      isRefreshing = false;
    }
  }

  async function onApiChange() {
    // Drop anything still in flight for the previous API.
    runner.reset();
    fields = [];
    fieldSearch = "";
    sobjectSearch = "";
    showSObjectOptions = false;
    builder = {
      ...builder,
      sobject: "",
      selectedFields: ["Id"],
      filters: [],
      filterLogic: "AND",
      orderBy: undefined,
      limit: undefined,
    };
    await loadSObjects();
  }

  async function pickSObject(apiName: string) {
    if (!activeOrg) return;
    runner.reset();
    if (!apiName) {
      builder = {
        ...builder,
        sobject: "",
        selectedFields: ["Id"],
        filters: [],
        filterLogic: "AND",
        orderBy: undefined,
        limit: undefined,
      };
      fields = [];
      fieldSearch = "";
      sobjectSearch = "";
      showSObjectOptions = false;
      return;
    }

    builder = {
      ...builder,
      sobject: apiName,
      selectedFields: ["Id"],
      filters: [],
      filterLogic: "AND",
      orderBy: undefined,
      limit: undefined,
    };
    fields = [];
    fieldSearch = "";
    if (!(await loadFields(apiName))) return;
    const selected = sobjects.find((entry) => entry.apiName === apiName);
    if (selected) {
      sobjectSearch = formatSObjectOption(selected);
    }
    showSObjectOptions = false;
  }

  function formatSObjectOption(sobject: SObjectSummary): string {
    return `${sobject.label} (${sobject.apiName})`;
  }

  function resolveSObjectApiName(value: string): string | undefined {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const exactApiName = sobjects.find(
      (entry) => entry.apiName.toLowerCase() === trimmed.toLowerCase(),
    );
    if (exactApiName) return exactApiName.apiName;
    const exactFormatted = sobjects.find(
      (entry) => formatSObjectOption(entry).toLowerCase() === trimmed.toLowerCase(),
    );
    if (exactFormatted) return exactFormatted.apiName;
    const exactLabel = sobjects.find(
      (entry) => entry.label.toLowerCase() === trimmed.toLowerCase(),
    );
    if (exactLabel) return exactLabel.apiName;
    return undefined;
  }

  async function onSObjectInputChange(value: string) {
    sobjectSearch = value;
    const apiName = resolveSObjectApiName(value);
    if (apiName) {
      await pickSObject(apiName);
      return;
    }
    showSObjectOptions = true;
    if (!value.trim() && builder.sobject) {
      await pickSObject("");
    }
  }

  async function selectSObjectOption(sobject: SObjectSummary) {
    await pickSObject(sobject.apiName);
  }

  async function onSObjectInputKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      showSObjectOptions = false;
      return;
    }
    if (event.key !== "Enter") return;
    if (filteredSObjects.length === 0) return;
    event.preventDefault();
    await selectSObjectOption(filteredSObjects[0]);
  }

  function toggleField(apiName: string) {
    if (builder.selectedFields.includes(apiName)) {
      builder.selectedFields = builder.selectedFields.filter((field) => field !== apiName);
      return;
    }
    builder.selectedFields = [...builder.selectedFields, apiName];
  }

  function addFilter() {
    const firstField = filterableFields[0];
    const fieldName = firstField?.apiName ?? "";
    const operator = fieldName
      ? (getOperatorOptions(firstField).find(
          (value) => value !== "= null" && value !== "!= null",
        ) ?? "=")
      : "=";
    const value = "";
    builder.filters = [
      ...builder.filters,
      { field: fieldName, operator, value, fieldType: firstField?.type },
    ];
  }

  function removeFilter(index: number) {
    builder.filters = builder.filters.filter((_, position) => position !== index);
  }

  function onFilterFieldChange(index: number, fieldName: string) {
    const field = fields.find((entry) => entry.apiName === fieldName);
    const fallback = getOperatorOptions(field).find((value) => value !== "= null") ?? "=";
    const next = [...builder.filters];
    next[index] = {
      ...next[index],
      field: fieldName,
      operator: fallback,
      value: "",
      fieldType: field?.type,
    };
    builder.filters = next;
  }

  function onFilterOperatorChange(index: number, operator: string) {
    const next = [...builder.filters];
    const value = isValueLessOperator(operator) ? "" : next[index]?.value;
    next[index] = { ...next[index], operator, value };
    builder.filters = next;
  }

  function onFilterValueChange(index: number, value: string) {
    const next = [...builder.filters];
    next[index] = { ...next[index], value };
    builder.filters = next;
  }

  function onOrderByFieldChange(field: string) {
    if (!field) {
      builder.orderBy = undefined;
      return;
    }
    builder.orderBy = { field, direction: builder.orderBy?.direction ?? "ASC" };
  }

  function onLimitChange(value: string) {
    const parsed = Number.parseInt(value, 10);
    builder.limit = Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
  }

  function selectAllVisibleFields() {
    const names = filteredFields.map((field) => field.apiName);
    builder.selectedFields = Array.from(new Set([...builder.selectedFields, ...names]));
  }

  function clearSelectedFields() {
    builder.selectedFields = [];
  }

  function switchToRaw() {
    rawSoql = buildSoql(builder);
    mode = "raw";
  }

  function resetToBuilder() {
    mode = "builder";
    rawSoql = "";
  }

  /** The query on screen, if there is an org to run it against. */
  function currentQuery() {
    const soql = effectiveSoql.trim();
    return activeOrg && soql ? { username: activeOrg.username, api, soql } : undefined;
  }

  function runPreview() {
    const query = currentQuery();
    if (query) void runner.runPreview(query);
  }

  function runFullQuery() {
    const query = currentQuery();
    if (query) void runner.runFullQuery(query);
  }

  function exportData(format: ExportFormat) {
    const query = currentQuery();
    if (query) void runner.exportData(query, format);
  }

  function getOperatorOptions(field: SoqlFieldInfo | undefined): string[] {
    if (!field) return ["=", "!=", "LIKE"];
    const type = field.type.toLowerCase();
    if (type === "picklist" || type === "multipicklist") return ["=", "!=", "IN"];
    if (
      type === "string" ||
      type === "textarea" ||
      type === "email" ||
      type === "phone" ||
      type === "url"
    )
      return ["=", "!=", "LIKE"];
    if (
      type === "int" ||
      type === "double" ||
      type === "currency" ||
      type === "percent" ||
      type === "date" ||
      type === "datetime" ||
      type === "time"
    ) {
      return ["=", "!=", "<", "<=", ">", ">="];
    }
    return ["=", "!="];
  }

  function isPicklistFilter(filter: SoqlFilter): boolean {
    const field = fields.find((entry) => entry.apiName === filter.field);
    if (!field) return false;
    return (
      isPicklistField(field) &&
      Array.isArray(field.picklistValues) &&
      field.picklistValues.length > 0 &&
      filter.operator !== "IN"
    );
  }

  function isPicklistInFilter(filter: SoqlFilter): boolean {
    const field = fields.find((entry) => entry.apiName === filter.field);
    if (!field) return false;
    return (
      isPicklistField(field) &&
      Array.isArray(field.picklistValues) &&
      field.picklistValues.length > 0 &&
      filter.operator === "IN"
    );
  }

  function isPicklistField(field: SoqlFieldInfo): boolean {
    const type = field.type.toLowerCase();
    return type === "picklist" || type === "multipicklist";
  }

  function getSelectedInValues(value: string | undefined): string[] {
    if (!value) return [];
    const match = value.match(/^[(](.*)[)]$/);
    if (!match) return [];
    return match[1]
      .split(",")
      .map((entry) =>
        entry
          .trim()
          .replace(/^'(.*)'$/, "$1")
          .replaceAll("\\'", "'"),
      )
      .filter((entry) => entry.length > 0);
  }

  function onFilterInValuesChange(index: number, selectedValues: string[]) {
    const formatted = selectedValues.length
      ? `(${selectedValues.map((value) => `'${value.replaceAll("'", "\\'")}'`).join(",")})`
      : "";
    onFilterValueChange(index, formatted);
  }

  function isValueLessOperator(operator: string): boolean {
    return operator === "= null" || operator === "!= null";
  }

  function showToast(msg: string, v: "info" | "success" | "error" = "success") {
    toastMessage = msg;
    toastVariant = v;
    toastVisible = true;
  }

  function triggerDownload(content: string, fileName: string, contentType: string) {
    const url = URL.createObjectURL(new Blob([content], { type: contentType }));
    clickDownload(url, fileName);
    URL.revokeObjectURL(url);
  }

  function clickDownload(href: string, fileName: string) {
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  }

  function createEditorView(container: HTMLDivElement, doc: string, editable: boolean) {
    editorView?.destroy();
    editorView = new EditorView({
      state: EditorState.create({
        doc,
        extensions: [
          basicSetup,
          oneDark,
          sql(),
          autocompletion({ override: [] }),
          EditorState.readOnly.of(!editable),
          EditorView.lineWrapping,
          EditorView.updateListener.of((update) => {
            if (!update.docChanged || mode !== "raw") return;
            rawSoql = update.state.doc.toString();
          }),
        ],
      }),
      parent: container,
    });
  }

  async function copyQueryText() {
    const value = editorView?.state.doc.toString() ?? editorText;
    try {
      await navigator.clipboard.writeText(value);
      showToast("Query copied.");
    } catch {
      showToast("Copy failed.", "error");
    }
  }

  function isErrorStatus(value: string): boolean {
    const text = value.toLowerCase();
    return text.includes("fail") || text.includes("invalid") || text.includes("error");
  }

  function formatCellValue(value: unknown): string {
    if (value === null || value === undefined) return "null";
    if (typeof value === "object") {
      try {
        return JSON.stringify(value);
      } catch {
        return "[object]";
      }
    }
    return String(value);
  }
</script>

<div class="panel soql-explorer">
  {#if !activeOrg}
    <div class="soql-toolbar-title">
      <p class="eyebrow">SOQL Explorer</p>
      <h2>SOQL</h2>
    </div>
    <div class="empty-state"><p>Select an active org to query.</p></div>
  {:else}
    <div class="soql-workspace">
      <aside class="soql-rail">
        <div class="soql-rail__title">
          <div>
            <p class="eyebrow">SOQL Explorer</p>
            <h2>SOQL</h2>
          </div>
          <button
            class="ghost-button"
            type="button"
            aria-label="Refresh object and field lists"
            onclick={() => void refreshDescribe()}
            disabled={isRefreshing}
          >
            Refresh
          </button>
        </div>
        <div class="soql-scope">
          <div class="soql-scope-api">
            <p class="eyebrow">API</p>
            <div class="soql-segment" role="group" aria-label="Query API">
              <button
                type="button"
                aria-pressed={api === "rest"}
                onclick={() => {
                  api = "rest";
                  void onApiChange();
                }}
              >
                REST
              </button>
              <button
                type="button"
                aria-pressed={api === "tooling"}
                onclick={() => {
                  api = "tooling";
                  void onApiChange();
                }}
              >
                Tooling
              </button>
            </div>
          </div>
          <label class="soql-scope-object">
            SObject
            <div
              class="soql-autocomplete"
              onfocusout={(event) => {
                const next = event.relatedTarget;
                if (next instanceof Node && event.currentTarget.contains(next)) {
                  return;
                }
                showSObjectOptions = false;
              }}
            >
              <input
                type="text"
                value={sobjectSearch}
                disabled={mode === "raw"}
                placeholder="Type to filter objects"
                autocomplete="off"
                spellcheck={false}
                role="combobox"
                aria-expanded={showSObjectOptions}
                aria-controls="soql-sobject-options"
                onfocus={() => {
                  if (mode === "raw") return;
                  showSObjectOptions = true;
                }}
                oninput={(event) => void onSObjectInputChange(event.currentTarget.value)}
                onkeydown={(event) => void onSObjectInputKeyDown(event)}
              />
              {#if showSObjectOptions && mode !== "raw"}
                <div class="soql-autocomplete-menu" id="soql-sobject-options" role="listbox">
                  {#if filteredSObjects.length === 0}
                    <p class="soql-autocomplete-empty">No matching objects.</p>
                  {:else}
                    {#each filteredSObjects as sobject (sobject.apiName)}
                      <button
                        type="button"
                        class="soql-autocomplete-option"
                        onmousedown={(event) => event.preventDefault()}
                        onclick={() => void selectSObjectOption(sobject)}
                      >
                        {formatSObjectOption(sobject)}
                      </button>
                    {/each}
                  {/if}
                </div>
              {/if}
            </div>
          </label>
        </div>
        <section class="soql-panel">
          <div class="soql-panel-head">
            <p class="eyebrow">Fields</p>
            <p class="muted soql-field-count">
              {builder.selectedFields.length} of {fields.length} selected
            </p>
          </div>
          <div class="soql-field-controls">
            <button
              type="button"
              class="btn btn--ghost"
              disabled={mode === "raw"}
              onclick={selectAllVisibleFields}
            >
              All
            </button>
            <button
              type="button"
              class="btn btn--ghost"
              disabled={mode === "raw"}
              onclick={clearSelectedFields}
            >
              Clear
            </button>
          </div>
          <input
            class="soql-field-search"
            placeholder="Search fields"
            bind:value={fieldSearch}
            disabled={mode === "raw"}
          />
          <div class="soql-field-list">
            {#each filteredFields as field (field.apiName)}
              {@const selected = builder.selectedFields.includes(field.apiName)}
              <button
                type="button"
                class="soql-field"
                aria-pressed={selected}
                disabled={mode === "raw"}
                onclick={() => toggleField(field.apiName)}
              >
                <span class="soql-field__check">{selected ? "✓" : ""}</span>
                <span class="soql-field__main">
                  <span class="soql-field__name">{field.apiName}</span>
                  <span class="soql-field__label">{field.label}</span>
                </span>
                <span class="soql-field__type">{field.type}</span>
              </button>
            {/each}
          </div>
        </section>
      </aside>

      <section class="soql-main">
        {#if mode !== "raw"}
          <div class="soql-filters-bar" data-collapsed={filtersCollapsed}>
            <div class="soql-filters-bar__section">
              <div class="soql-filters-bar__head">
                <button
                  type="button"
                  class="soql-section-toggle"
                  aria-expanded={!filtersCollapsed}
                  aria-controls="soql-filters-body"
                  onclick={() => {
                    filtersCollapsed = !filtersCollapsed;
                  }}
                  title={filtersCollapsed ? "Expand filters" : "Collapse filters"}
                >
                  <span class="soql-section-toggle__chevron" aria-hidden="true">▾</span>
                  <span class="eyebrow">Filters</span>
                  {#if builder.filters.length > 0}
                    <span class="soql-section-count">{builder.filters.length}</span>
                  {/if}
                </button>
                <div
                  class="soql-segment soql-segment--equal"
                  role="group"
                  aria-label="Filter logic"
                >
                  <button
                    type="button"
                    aria-pressed={builder.filterLogic === "AND"}
                    disabled={builder.filters.length < 2}
                    onclick={() => {
                      builder.filterLogic = "AND";
                    }}
                  >
                    AND
                  </button>
                  <button
                    type="button"
                    aria-pressed={builder.filterLogic === "OR"}
                    disabled={builder.filters.length < 2}
                    onclick={() => {
                      builder.filterLogic = "OR";
                    }}
                  >
                    OR
                  </button>
                </div>
                <button
                  type="button"
                  class="btn btn--ghost soql-add-filter"
                  disabled={!builder.sobject || filterableFields.length === 0}
                  onclick={() => {
                    addFilter();
                    filtersCollapsed = false;
                  }}
                >
                  + Add filter
                </button>
              </div>
              {#if !filtersCollapsed}
                <div class="soql-filters" id="soql-filters-body">
                  {#if builder.filters.length === 0}
                    <p class="soql-filters-empty">
                      No filters. Click <em>+ Add filter</em> to narrow results.
                    </p>
                  {/if}
                  {#each builder.filters as filter, index (index)}
                    {@const selectedField = fields.find((field) => field.apiName === filter.field)}
                    {@const operators = getOperatorOptions(selectedField)}
                    <div class="soql-filter-row">
                      <select
                        aria-label={`Filter field ${index + 1}`}
                        value={filter.field}
                        onchange={(event) => onFilterFieldChange(index, event.currentTarget.value)}
                      >
                        <option value="">Field</option>
                        {#each filterableFields as field (field.apiName)}
                          <option value={field.apiName}>{field.apiName}</option>
                        {/each}
                      </select>
                      <select
                        aria-label={`Filter operator ${index + 1}`}
                        value={filter.operator}
                        onchange={(event) =>
                          onFilterOperatorChange(index, event.currentTarget.value)}
                      >
                        {#each operators as operator (operator)}
                          <option value={operator}>{operator}</option>
                        {/each}
                      </select>
                      {#if isValueLessOperator(filter.operator)}
                        <input aria-label={`Filter value ${index + 1}`} disabled value="null" />
                      {:else if isPicklistInFilter(filter)}
                        <select
                          aria-label={`Filter value ${index + 1}`}
                          multiple
                          onchange={(event) =>
                            onFilterInValuesChange(
                              index,
                              Array.from(event.currentTarget.selectedOptions).map(
                                (option) => option.value,
                              ),
                            )}
                        >
                          {#each selectedField?.picklistValues ?? [] as picklistValue (picklistValue)}
                            <option
                              value={picklistValue}
                              selected={getSelectedInValues(filter.value).includes(picklistValue)}
                            >
                              {picklistValue}
                            </option>
                          {/each}
                        </select>
                      {:else if isPicklistFilter(filter)}
                        <select
                          aria-label={`Filter value ${index + 1}`}
                          value={filter.value ?? ""}
                          onchange={(event) =>
                            onFilterValueChange(index, event.currentTarget.value)}
                        >
                          <option value="">Value</option>
                          {#each selectedField?.picklistValues ?? [] as picklistValue (picklistValue)}
                            <option value={picklistValue}>{picklistValue}</option>
                          {/each}
                        </select>
                      {:else}
                        <input
                          aria-label={`Filter value ${index + 1}`}
                          value={filter.value ?? ""}
                          oninput={(event) => onFilterValueChange(index, event.currentTarget.value)}
                          placeholder="Value"
                        />
                      {/if}
                      <button
                        type="button"
                        class="btn btn--ghost soql-filter-remove"
                        aria-label={`Remove filter ${index + 1}`}
                        onclick={() => removeFilter(index)}
                      >
                        ×
                      </button>
                    </div>
                  {/each}
                </div>
              {/if}
            </div>
            <div class="soql-filters-bar__section soql-filters-bar__section--sort">
              <div class="soql-filters-bar__head">
                <button
                  type="button"
                  class="soql-section-toggle"
                  aria-expanded={!sortCollapsed}
                  aria-controls="soql-sort-body"
                  onclick={() => {
                    sortCollapsed = !sortCollapsed;
                  }}
                  title={sortCollapsed ? "Expand sort & limit" : "Collapse sort & limit"}
                >
                  <span class="soql-section-toggle__chevron" aria-hidden="true">▾</span>
                  <span class="eyebrow">Sort &amp; Limit</span>
                  {#if sortCollapsed && (builder.orderBy?.field || builder.limit != null)}
                    <span class="soql-section-count soql-section-count--summary">
                      {#if builder.orderBy?.field}{builder.orderBy.field}
                        {builder.orderBy.direction}{/if}
                      {#if builder.orderBy?.field && builder.limit != null}·{/if}
                      {#if builder.limit != null}LIMIT {builder.limit}{/if}
                    </span>
                  {/if}
                </button>
              </div>
              {#if !sortCollapsed}
                <div class="soql-sort-grid" id="soql-sort-body">
                  <label class="soql-sort-field">
                    <span>Sort by</span>
                    <select
                      aria-label="Order by field"
                      value={builder.orderBy?.field ?? ""}
                      onchange={(event) => onOrderByFieldChange(event.currentTarget.value)}
                    >
                      <option value="">— none —</option>
                      {#each sortableFields as field (field.apiName)}
                        <option value={field.apiName}>{field.apiName}</option>
                      {/each}
                    </select>
                  </label>
                  <label class="soql-sort-field">
                    <span>Direction</span>
                    <select
                      aria-label="Order direction"
                      disabled={!builder.orderBy?.field}
                      value={builder.orderBy?.direction ?? "ASC"}
                      onchange={(event) => {
                        if (!builder.orderBy) return;
                        builder.orderBy = {
                          ...builder.orderBy,
                          direction: event.currentTarget.value as "ASC" | "DESC",
                        };
                      }}
                    >
                      <option value="ASC">Ascending</option>
                      <option value="DESC">Descending</option>
                    </select>
                  </label>
                  <label class="soql-sort-field">
                    <span>Limit</span>
                    <input
                      aria-label="Row limit"
                      type="number"
                      min="1"
                      step="1"
                      value={builder.limit?.toString() ?? ""}
                      oninput={(event) => onLimitChange(event.currentTarget.value)}
                      placeholder="No limit"
                    />
                  </label>
                </div>
              {/if}
            </div>
          </div>
        {/if}

        <div class="soql-editor" data-collapsed={editorCollapsed}>
          <div class="soql-editor__bar">
            <button
              type="button"
              class="soql-section-toggle soql-editor__title"
              aria-expanded={!editorCollapsed}
              aria-controls="soql-editor-surface"
              onclick={() => {
                editorCollapsed = !editorCollapsed;
              }}
              title={editorCollapsed ? "Expand query" : "Collapse query"}
            >
              <span class="soql-section-toggle__chevron" aria-hidden="true">▾</span>
              <span class="eyebrow">Query</span>
              {#if mode === "raw"}
                <span class="soql-mode-badge">RAW</span>
              {/if}
            </button>
            <div class="soql-editor__actions">
              <button class="btn btn--ghost" type="button" onclick={() => void copyQueryText()}>
                Copy
              </button>
              {#if mode === "builder"}
                <button
                  class="btn btn--ghost"
                  type="button"
                  onclick={switchToRaw}
                  disabled={!builder.sobject}
                >
                  Edit as raw SOQL
                </button>
              {:else}
                <button class="btn btn--ghost" type="button" onclick={resetToBuilder}>
                  Reset to builder
                </button>
              {/if}
            </div>
          </div>
          <div class="soql-editor-surface" id="soql-editor-surface" bind:this={editorHost}></div>
        </div>

        {#if runner.validation}
          {#if runner.validation === "Valid" && !validDismissed}
            <p class="soql-status soql-status--ok">
              Valid SOQL
              <button
                type="button"
                class="soql-status__dismiss"
                aria-label="Dismiss"
                onclick={() => {
                  validDismissed = true;
                }}
              >
                ×
              </button>
            </p>
          {:else if runner.validation !== "Valid"}
            <div class="soql-error" role="alert">
              {#if parsedValidation?.line || parsedValidation?.column}
                <span class="soql-error__loc">
                  Line {parsedValidation.line ?? "?"}, Column {parsedValidation.column ?? "?"}
                </span>
              {/if}
              <p class="soql-error__msg">{parsedValidation?.message ?? runner.validation}</p>
            </div>
          {/if}
        {/if}

        {#if runner.actionMessage}
          <p
            class={`soql-status ${isErrorStatus(runner.actionMessage) ? "soql-status--error" : "soql-status--info"}`}
            role={isErrorStatus(runner.actionMessage) ? "alert" : undefined}
          >
            {runner.actionMessage}
          </p>
        {/if}

        <div class="soql-actions">
          {#if isProduction}
            <button
              class="btn btn--ghost"
              type="button"
              onclick={runPreview}
              disabled={!effectiveSoql.trim()}
            >
              Run preview
            </button>
          {/if}
          <button
            class="btn btn--primary"
            type="button"
            onclick={runFullQuery}
            disabled={!effectiveSoql.trim() || runner.isRunningFull}
          >
            {runner.isRunningFull ? "Running..." : "Run"}
          </button>
          <div class="spacer"></div>
          <button
            class="btn btn--ghost"
            type="button"
            onclick={() => exportData("csv")}
            disabled={!effectiveSoql.trim() || runner.isExporting}
          >
            Download CSV
          </button>
          <button
            class="btn btn--ghost"
            type="button"
            onclick={() => exportData("json")}
            disabled={!effectiveSoql.trim() || runner.isExporting}
          >
            Download JSON
          </button>
        </div>

        <div class="soql-results">
          <div class="soql-results__head">
            <p class="eyebrow">Results</p>
            <span class="soql-results__count">{displayedRows.length.toLocaleString()} rows</span>
          </div>
          {#if effectiveColumns.length === 0}
            <div class="empty-state">
              <p>
                {runner.tooLargeInteractive
                  ? "Result set is too large for interactive rendering. Use export controls."
                  : "Run a query to see results."}
              </p>
            </div>
          {:else}
            <div class="soql-table-scroll">
              <div class="metadata-table">
                <div
                  class="metadata-row table-heading"
                  style={`grid-template-columns: repeat(${effectiveColumns.length}, minmax(140px, 1fr));`}
                >
                  {#each effectiveColumns as column (column)}<span>{column}</span>{/each}
                </div>
                {#each displayedRows as row, i (i)}
                  <div
                    class="metadata-row"
                    style={`grid-template-columns: repeat(${effectiveColumns.length}, minmax(140px, 1fr));`}
                  >
                    {#each effectiveColumns as column (column)}
                      {@const formatted = formatCellValue(getPathValue(row, column))}
                      <span
                        class={`soql-cell ${formatted === "null" ? "soql-cell--null" : ""}`}
                        title={formatted}
                      >
                        {formatted}
                      </span>
                    {/each}
                  </div>
                {/each}
              </div>
            </div>
          {/if}
        </div>
      </section>
    </div>
  {/if}
</div>

<Toast
  message={toastMessage}
  visible={toastVisible}
  variant={toastVariant}
  ondismiss={() => {
    toastVisible = false;
  }}
/>
