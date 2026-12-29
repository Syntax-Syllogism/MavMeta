import type { MetadataComponentSummary, MetadataTypeSummary } from "../../shared/metadata";
import type { OrgSummary } from "../../shared/org";
import { toErrorMessage } from "../error-message";
import { clearOrgCaches } from "../org-caches";
import {
  buildMetadataComponentGroups,
  matchesMetadataComponentSearch,
  matchesMetadataTypeFilter,
} from "./metadata-view-model";
import type { OrgMetadataLoader } from "./org-metadata-loader";

export type MetadataExplorerControllerOptions = {
  orgMetadata: OrgMetadataLoader;
  getActiveOrg: () => OrgSummary | undefined;
  /** Whether the Metadata tool is on screen, so a dropped listing can be reloaded now. */
  isToolShown: () => boolean;
  setStatusMessage: (message: string) => void;
};

/**
 * Owns metadata type discovery, the component listing and the component inspector.
 *
 * Reset contract:
 * - Org changes call `handleOrgChange()`, after `OrgMetadataLoader.reset()` has dropped
 *   the requests in flight.
 * - Anything that may have changed an org calls `handleOrgInvalidated(username)`, after
 *   the loader's cache for that org has been cleared.
 */
export class MetadataExplorerController {
  private readonly deps!: MetadataExplorerControllerOptions;

  isLoadingMetadataTypes = $state(false);
  metadataTypes = $state<MetadataTypeSummary[]>([]);
  metadataTypesError = $state<string | undefined>();
  metadataTypeFilter = $state("");
  metadataApiVersion = $state<string | undefined>();
  metadataTargetUsername = $state<string | undefined>();
  selectedMetadataTypeXmlName = $state("");
  isLoadingMetadataComponents = $state(false);
  metadataComponents = $state<MetadataComponentSummary[]>([]);
  metadataComponentErrors = $state<string[]>([]);
  metadataComponentSearch = $state("");
  metadataComponentTargetType = $state<string | undefined>();
  selectedMetadataComponentFullName = $state<string | undefined>();
  expandedMetadataGroups = $state<string[]>([]);
  isMetadataInspectorExpanded = $state(true);
  isXmlSectionOpen = $state(false);
  isLoadingComponentSource = $state(false);
  componentSource = $state<string | undefined>();
  componentSourceError = $state<string | undefined>();
  /** The listed components may name deleted ones; list again when the tool is shown. */
  private isMetadataListingStale = false;

  selectedMetadataType = $derived(
    this.metadataTypes.find(
      (metadataType) => metadataType.xmlName === this.selectedMetadataTypeXmlName,
    ),
  );
  visibleMetadataTypes = $derived(
    this.metadataTypes.filter((metadataType) =>
      matchesMetadataTypeFilter(metadataType, this.metadataTypeFilter),
    ),
  );
  filteredMetadataComponents = $derived(
    this.metadataComponents.filter((component) =>
      matchesMetadataComponentSearch(component, this.metadataComponentSearch),
    ),
  );
  metadataComponentGroups = $derived(
    buildMetadataComponentGroups(this.filteredMetadataComponents, this.expandedMetadataGroups),
  );
  shouldGroupMetadataComponents = $derived(this.selectedMetadataType?.inFolder === true);
  selectedMetadataComponent = $derived(
    this.metadataComponents.find(
      (component) => component.fullName === this.selectedMetadataComponentFullName,
    ),
  );

  constructor(deps: MetadataExplorerControllerOptions) {
    this.deps = deps;
  }

  /** Loads types, and replaces a listing that went stale while the tool was hidden. */
  showTool() {
    void this.loadMetadataTypes();
    if (this.isMetadataListingStale) {
      this.isMetadataListingStale = false;
      void this.listMetadataComponents();
    }
  }

  async loadMetadataTypes(forceRefresh = false) {
    const { orgMetadata, setStatusMessage } = this.deps;
    const activeOrg = this.deps.getActiveOrg();
    if (!activeOrg) {
      setStatusMessage("Select an active org before discovering metadata.");
      this.metadataTypes = [];
      this.metadataTypesError = undefined;
      this.metadataApiVersion = undefined;
      this.metadataTargetUsername = undefined;
      return;
    }

    this.metadataTypesError = undefined;
    const request = orgMetadata.begin("types", activeOrg.username);
    const cached = orgMetadata.cachedTypes(request.username);
    if (!forceRefresh && cached) {
      this.isLoadingMetadataTypes = false;
      this.metadataTypes = cached.types;
      this.metadataApiVersion = cached.apiVersion;
      this.metadataTargetUsername = activeOrg.username;
      setStatusMessage(`Loaded ${cached.types.length} cached metadata types.`);
      return;
    }

    if (forceRefresh) clearOrgCaches(request.username);
    this.isLoadingMetadataTypes = true;
    this.metadataTargetUsername = activeOrg.username;
    setStatusMessage(`Discovering metadata types for ${activeOrg.alias ?? activeOrg.username}.`);

    try {
      const response = await orgMetadata.loadTypes(request, forceRefresh);
      if (!request.isCurrent()) return;
      this.metadataTypes = response.types;
      this.metadataApiVersion = response.apiVersion;
      if (
        this.selectedMetadataTypeXmlName &&
        !response.types.some(
          (metadataType) => metadataType.xmlName === this.selectedMetadataTypeXmlName,
        )
      ) {
        this.clearComponentExplorer();
      }
      setStatusMessage(`Discovered ${response.types.length} metadata types.`);
    } catch (error) {
      if (!request.isCurrent()) return;
      // Preserve the last successful type summaries so any open component explorer
      // keeps its selected type metadata (grouping, component Refresh) while the alert shows.
      this.metadataTypesError = toErrorMessage(error);
      setStatusMessage(toErrorMessage(error));
    } finally {
      if (request.isCurrent()) this.isLoadingMetadataTypes = false;
    }
  }

  selectMetadataComponent(fullName: string) {
    if (this.selectedMetadataComponentFullName === fullName) {
      return;
    }
    this.deps.orgMetadata.invalidate("source");
    this.isLoadingComponentSource = false;
    this.selectedMetadataComponentFullName = fullName;
    this.componentSource = undefined;
    this.componentSourceError = undefined;
  }

  async listMetadataComponents(
    metadataType: MetadataTypeSummary | undefined = this.selectedMetadataType,
    forceRefresh = false,
  ) {
    const { orgMetadata, setStatusMessage } = this.deps;
    const activeOrg = this.deps.getActiveOrg();
    if (!activeOrg) {
      setStatusMessage("Select an active org before listing metadata components.");
      return;
    }

    if (!metadataType) {
      setStatusMessage("Select a metadata type before listing components.");
      return;
    }

    const request = orgMetadata.begin("components", activeOrg.username);
    orgMetadata.invalidate("source");
    this.isLoadingComponentSource = false;
    this.componentSource = undefined;
    this.componentSourceError = undefined;
    this.selectedMetadataTypeXmlName = metadataType.xmlName;
    this.isLoadingMetadataComponents = true;
    this.metadataComponents = [];
    this.metadataComponentErrors = [];
    this.selectedMetadataComponentFullName = undefined;
    this.expandedMetadataGroups = [];
    this.metadataComponentTargetType = metadataType.xmlName;
    setStatusMessage(
      `Listing ${metadataType.label} components for ${activeOrg.alias ?? activeOrg.username}.`,
    );
    const cached = orgMetadata.cachedComponents(request.username, metadataType.xmlName);
    if (!forceRefresh && cached) {
      this.showComponents(cached);
      setStatusMessage(
        cached.components.length
          ? `Loaded ${cached.components.length} cached ${metadataType.label} components.`
          : `No ${metadataType.label} components returned.`,
      );
      this.isLoadingMetadataComponents = false;
      return;
    }

    if (forceRefresh) clearOrgCaches(request.username);
    try {
      const response = await orgMetadata.loadComponents(
        request,
        metadataType.xmlName,
        forceRefresh,
      );
      if (!request.isCurrent()) return;
      this.showComponents(response);
      setStatusMessage(
        response.components.length
          ? `Listed ${response.components.length} ${metadataType.label} components.`
          : `No ${metadataType.label} components returned.`,
      );
    } catch (error) {
      if (!request.isCurrent()) return;
      const message = toComponentListErrorMessage(error);
      this.metadataComponentErrors = [message];
      setStatusMessage(message);
    } finally {
      if (request.isCurrent()) {
        this.isLoadingMetadataComponents = false;
      }
    }
  }

  cancelMetadataListing() {
    if (!this.isLoadingMetadataComponents) return;
    this.deps.orgMetadata.invalidate("components");
    this.isLoadingMetadataComponents = false;
    this.deps.setStatusMessage("Component listing canceled.");
  }

  async loadComponentSource() {
    const { orgMetadata } = this.deps;
    const activeOrg = this.deps.getActiveOrg();
    const component = this.selectedMetadataComponent;
    if (!activeOrg || !component) {
      return;
    }

    // If we already have the source for this specific component, don't reload.
    // componentSource is cleared in selectMetadataComponent whenever selection changes.
    if (
      this.componentSource !== undefined ||
      this.componentSourceError ||
      this.isLoadingComponentSource
    ) {
      return;
    }

    const request = orgMetadata.begin("source", activeOrg.username);
    const targetFullName = component.fullName;
    const targetType = component.type;

    this.isLoadingComponentSource = true;
    this.componentSourceError = undefined;

    try {
      const response = await orgMetadata.loadSource(request.username, targetType, targetFullName);
      if (!request.isCurrent()) return;

      if (response.error) {
        this.componentSourceError = response.error.message;
      } else {
        this.componentSource = response.source;
        if (response.source === undefined)
          this.componentSourceError = "Component source was not returned.";
      }
    } catch (error) {
      if (request.isCurrent()) {
        this.componentSourceError = toErrorMessage(error);
      }
    } finally {
      if (request.isCurrent()) {
        this.isLoadingComponentSource = false;
      }
    }
  }

  toggleMetadataGroup(groupName: string) {
    this.expandedMetadataGroups = this.expandedMetadataGroups.includes(groupName)
      ? this.expandedMetadataGroups.filter((candidate) => candidate !== groupName)
      : [...this.expandedMetadataGroups, groupName];
  }

  handleOrgChange() {
    this.isLoadingMetadataTypes = false;
    this.metadataTypes = [];
    this.metadataTypesError = undefined;
    this.metadataApiVersion = undefined;
    this.metadataTargetUsername = undefined;
    this.selectedMetadataTypeXmlName = "";
    this.clearComponentExplorer();
    // Types load when the Metadata tool opens. If it is already open, load
    // them for the new org now; otherwise the panel stays empty.
    if (this.deps.getActiveOrg() && this.deps.isToolShown()) {
      void this.loadMetadataTypes();
    }
  }

  handleOrgInvalidated(username: string) {
    if (this.deps.getActiveOrg()?.username !== username) return;
    this.deps.orgMetadata.invalidate("source");
    this.isXmlSectionOpen = false;
    this.clearComponentSource();
    this.invalidateListing();
  }

  /** Drops a component listing that may name deleted components, and lists again. */
  private invalidateListing() {
    if (!this.metadataComponentTargetType) return;
    this.deps.orgMetadata.invalidate("components");
    this.isLoadingMetadataComponents = false;
    this.metadataComponents = [];
    this.metadataComponentErrors = [];
    this.selectedMetadataComponentFullName = undefined;
    if (this.deps.isToolShown()) void this.listMetadataComponents();
    else this.isMetadataListingStale = true;
  }

  private clearComponentExplorer() {
    this.deps.orgMetadata.invalidate("components", "source");
    this.isLoadingMetadataComponents = false;
    this.metadataComponents = [];
    this.metadataComponentErrors = [];
    this.metadataComponentSearch = "";
    this.metadataComponentTargetType = undefined;
    this.selectedMetadataComponentFullName = undefined;
    this.expandedMetadataGroups = [];
    this.isXmlSectionOpen = false;
    this.clearComponentSource();
  }

  private clearComponentSource() {
    this.componentSource = undefined;
    this.componentSourceError = undefined;
    this.isLoadingComponentSource = false;
  }

  private showComponents(response: {
    components: MetadataComponentSummary[];
    errors: Array<{ scope?: string; message: string }>;
  }) {
    this.metadataComponents = response.components;
    this.metadataComponentErrors = response.errors.map((error) =>
      error.scope ? `${error.scope}: ${error.message}` : error.message,
    );
    if (response.components.length > 0) {
      this.selectMetadataComponent(response.components[0].fullName);
    } else {
      this.selectedMetadataComponentFullName = undefined;
      this.componentSource = undefined;
      this.componentSourceError = undefined;
    }
    // All groups collapsed by default per user feedback
    this.expandedMetadataGroups = [];
  }
}

function toComponentListErrorMessage(error: unknown) {
  const message = toErrorMessage(error);

  if (message.includes("no handler") && message.includes("listMetadataComponents")) {
    return "The backend has not loaded component listing yet. Restart MavMeta so the new endpoint handlers are registered.";
  }

  return message;
}
