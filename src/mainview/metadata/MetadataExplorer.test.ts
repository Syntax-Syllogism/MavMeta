import { fireEvent, screen, within } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";

import type { MetadataComponentSummary, MetadataTypeSummary } from "../../shared/metadata";
import { buildMetadataComponentGroups } from "./metadata-view-model";
import { renderExplorer } from "../../test/render-explorer";

describe("MetadataExplorer", () => {
  const activeOrg = { username: "user@example.com", alias: "my-org" };
  const apexClassType: MetadataTypeSummary = {
    xmlName: "ApexClass",
    label: "Apex Class",
    directoryName: "classes",
    childXmlNames: [],
    inFolder: false,
    metaFile: false,
  };
  const reportType: MetadataTypeSummary = {
    xmlName: "Report",
    label: "Report",
    directoryName: "reports",
    childXmlNames: [],
    inFolder: true,
    metaFile: false,
  };

  const components: MetadataComponentSummary[] = [
    {
      fullName: "AccountController",
      type: "ApexClass",
      lastModifiedByName: "Ada Admin",
      lastModifiedDate: "2026-05-01T00:00:00.000Z",
    },
    {
      fullName: "pkg__ManagedController",
      type: "ApexClass",
      lastModifiedByName: "Managed Package",
      lastModifiedDate: "2026-05-02T00:00:00.000Z",
    },
  ];

  const defaultProps = {
    activeOrg,
    isLoadingMetadataTypes: false,
    metadataTypesError: undefined as string | undefined,
    onLoadMetadataTypes: vi.fn(),
    metadataTypeFilter: "",
    metadataTypes: [apexClassType, reportType],
    visibleMetadataTypes: [apexClassType, reportType],
    selectedMetadataTypeXmlName: "ApexClass",
    metadataComponents: components,
    onListMetadataComponents: vi.fn(),
    isLoadingMetadataComponents: false,
    selectedMetadataComponent: components[0],
    isMetadataInspectorExpanded: true,
    metadataComponentSearch: "",
    metadataComponentErrors: [],
    shouldGroupMetadataComponents: false,
    metadataComponentGroups: buildMetadataComponentGroups(components, []),
    onToggleMetadataGroup: vi.fn(),
    onIsComponentStaged: vi.fn().mockReturnValue(false),
    onToggleStagedItem: vi.fn(),
    onToggleAllStagedItems: vi.fn(),
    selectedMetadataComponentFullName: components[0].fullName,
    onSelectMetadataComponent: vi.fn(),
    filteredMetadataComponents: components,
    metadataComponentTargetType: "ApexClass",
    metadataTargetUsername: "user@example.com",
    isLoadingComponentSource: false,
    componentSource: undefined,
    componentSourceError: undefined,
    isXmlSectionOpen: false,
    onLoadComponentSource: vi.fn(),
    onCancelMetadataListing: vi.fn(),
  };

  it("shows grouped component sections for foldered metadata types", async () => {
    const reportComponents: MetadataComponentSummary[] = [
      {
        fullName: "Sales/ByMonth",
        type: "Report",
        folder: "Sales",
        lastModifiedByName: "Ada Admin",
        lastModifiedDate: "2026-05-01T00:00:00.000Z",
      },
    ];

    const onToggleMetadataGroup = vi.fn();

    renderExplorer({
      ...defaultProps,
      selectedMetadataTypeXmlName: "Report",
      metadataComponents: reportComponents,
      filteredMetadataComponents: reportComponents,
      shouldGroupMetadataComponents: true,
      metadataComponentGroups: buildMetadataComponentGroups(reportComponents, []),
      onToggleMetadataGroup,
    });

    const salesToggle = (await screen.findAllByRole("button", { name: /Sales/ })).find((button) =>
      button.classList.contains("group-toggle"),
    );
    if (!salesToggle) throw new Error("Sales group toggle not found");

    // Groups are collapsed by default in this test setup
    expect(screen.queryByRole("button", { name: "ByMonth" })).toBeNull();

    // Expand
    await fireEvent.click(salesToggle);
    expect(onToggleMetadataGroup).toHaveBeenCalledWith("Sales");
  });

  it("toggles the component inspector details", async () => {
    const { rerender } = renderExplorer(defaultProps);

    // Inspector is expanded by default in props
    expect(screen.getByText("Developer Name")).toBeTruthy();

    // Toggle via prop change (simulating App state change)
    await rerender({ isMetadataInspectorExpanded: false });
    expect(screen.queryByText("Developer Name")).toBeNull();

    // Toggle back
    await rerender({ isMetadataInspectorExpanded: true });
    expect(screen.getByText("Developer Name")).toBeTruthy();
  });

  it("keeps full inspector header details visible when folded", async () => {
    const { rerender } = renderExplorer(defaultProps);

    await rerender({ isMetadataInspectorExpanded: false });
    const inspector = screen.getByLabelText("Component details");
    expect(within(inspector).getByText("ApexClass")).toBeTruthy();
    expect(within(inspector).getByRole("heading", { name: "AccountController" })).toBeTruthy();
    expect(within(inspector).getByRole("button", { name: "Refresh" })).toBeTruthy();
    expect(screen.queryByText("Developer Name")).toBeNull();
  });

  it("uses explorer pane wrappers and toggles expanded layout class", async () => {
    const { container, rerender } = renderExplorer(defaultProps);
    const explorer = container.querySelector(".component-explorer");
    if (!explorer) throw new Error("component explorer not found");

    expect(container.querySelector(".explorer-inspector-pane")).toBeTruthy();
    expect(container.querySelector(".explorer-list-pane")).toBeTruthy();
    expect(explorer.classList.contains("inspector-expanded")).toBe(true);

    await rerender({ isMetadataInspectorExpanded: false });
    expect(explorer.classList.contains("inspector-expanded")).toBe(false);
  });

  it("loads View Source lazily when expanded", async () => {
    const onLoadComponentSource = vi.fn();
    renderExplorer({
      ...defaultProps,
      onLoadComponentSource,
    });

    const xmlDisclosure = screen.getByText("View Source").closest("details");
    if (!xmlDisclosure) throw new Error("XML disclosure not found");

    // Expand to trigger load
    xmlDisclosure.open = true;
    await fireEvent(xmlDisclosure, new Event("toggle"));

    expect(onLoadComponentSource).toHaveBeenCalled();
  });

  it("shows error state when XML loading fails", async () => {
    renderExplorer({
      ...defaultProps,
      isXmlSectionOpen: true,
      componentSourceError: "Failed to fetch source",
    });

    const xmlDisclosure = screen.getByText("View Source").closest("details");
    if (!xmlDisclosure) throw new Error("XML disclosure not found");

    expect(within(xmlDisclosure).getByText("Failed to fetch source")).toBeTruthy();
  });

  it("shows loading spinner while XML is loading", async () => {
    renderExplorer({
      ...defaultProps,
      isXmlSectionOpen: true,
      isLoadingComponentSource: true,
    });

    const xmlDisclosure = screen.getByText("View Source").closest("details");
    if (!xmlDisclosure) throw new Error("XML disclosure not found");

    expect(within(xmlDisclosure).getByText("Loading component source...")).toBeTruthy();
    expect(xmlDisclosure.querySelector(".spinner")).toBeTruthy();
  });

  it("renders XML source when available", async () => {
    const source = '<?xml version="1.0"?><ApexClass>AccountController</ApexClass>';
    renderExplorer({
      ...defaultProps,
      isXmlSectionOpen: true,
      componentSource: source,
    });

    const xmlDisclosure = screen.getByText("View Source").closest("details");
    if (!xmlDisclosure) throw new Error("XML disclosure not found");

    expect(within(xmlDisclosure).getByText(/AccountController/)).toBeTruthy();
  });

  it("updates XML state when selected component changes while open", async () => {
    const onLoadComponentSource = vi.fn();
    const { rerender } = renderExplorer({
      ...defaultProps,
      isXmlSectionOpen: true,
      onLoadComponentSource,
    });

    // Change selected component
    await rerender({
      selectedMetadataComponent: components[1],
      selectedMetadataComponentFullName: components[1].fullName,
      componentSource: undefined, // Reset source as App would
    });

    expect(onLoadComponentSource).toHaveBeenCalled();
  });

  it("automatically loads new XML when switching components if section is already open", async () => {
    const onLoadComponentSource = vi.fn();
    const { rerender } = renderExplorer({
      ...defaultProps,
      isXmlSectionOpen: true,
      onLoadComponentSource,
    });

    // Let's re-trigger it.
    await rerender({
      selectedMetadataComponent: components[1],
      selectedMetadataComponentFullName: components[1].fullName,
    });

    expect(onLoadComponentSource).toHaveBeenCalled();
  });

  it("shows listing errors instead of the empty state when a type cannot be listed", () => {
    renderExplorer({
      ...defaultProps,
      metadataComponents: [],
      filteredMetadataComponents: [],
      selectedMetadataComponent: undefined,
      selectedMetadataComponentFullName: "",
      metadataComponentGroups: buildMetadataComponentGroups([], []),
      metadataComponentErrors: ["listMetadata: No such column 'ManageableState'"],
    });

    const alert = screen.getByRole("alert");
    expect(within(alert).getByText("Could not list components")).toBeTruthy();
    expect(within(alert).getByText("listMetadata: No such column 'ManageableState'")).toBeTruthy();
    expect(screen.queryByText("No components returned")).toBeNull();
  });

  it("cancels component listing when Escape is pressed while loading", async () => {
    const onCancelMetadataListing = vi.fn();
    renderExplorer({
      ...defaultProps,
      isLoadingMetadataComponents: true,
      onCancelMetadataListing,
    });

    await fireEvent.keyDown(window, { key: "Escape" });
    expect(onCancelMetadataListing).toHaveBeenCalled();
  });

  it("does not cancel when Escape is pressed while not loading", async () => {
    const onCancelMetadataListing = vi.fn();
    renderExplorer({
      ...defaultProps,
      isLoadingMetadataComponents: false,
      onCancelMetadataListing,
    });

    await fireEvent.keyDown(window, { key: "Escape" });
    expect(onCancelMetadataListing).not.toHaveBeenCalled();
  });

  it("shows metadata type load error with Retry instead of empty state", async () => {
    const onLoadMetadataTypes = vi.fn();
    renderExplorer({
      ...defaultProps,
      metadataTypes: [],
      visibleMetadataTypes: [],
      metadataTypesError: "No authorization information found for user@example.com",
      onLoadMetadataTypes,
    });

    const alert = screen.getByRole("alert");
    expect(within(alert).getByText("Couldn't load metadata types")).toBeTruthy();
    expect(
      within(alert).getByText("No authorization information found for user@example.com"),
    ).toBeTruthy();
    expect(screen.queryByText("No metadata types returned")).toBeNull();

    await fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    expect(onLoadMetadataTypes).toHaveBeenCalledWith(true);
  });

  it("still shows empty state when type discovery succeeds with no types", () => {
    renderExplorer({
      ...defaultProps,
      metadataTypes: [],
      visibleMetadataTypes: [],
      metadataTypesError: undefined,
      metadataTargetUsername: activeOrg.username,
    });

    expect(screen.getByText("No metadata types returned")).toBeTruthy();
    expect(screen.queryByText("Couldn't load metadata types")).toBeNull();
  });

  it("shows a Refresh button for metadata types that skips the cache", async () => {
    const onLoadMetadataTypes = vi.fn();
    const { container, rerender } = renderExplorer({
      ...defaultProps,
      onLoadMetadataTypes,
    });

    const leftPanel = container.querySelector(".metadata-left") as HTMLElement;
    const refresh = within(leftPanel).getByRole("button", { name: "Refresh" });
    expect(refresh.hasAttribute("disabled")).toBe(false);

    await fireEvent.click(refresh);
    expect(onLoadMetadataTypes).toHaveBeenCalledWith(true);

    await rerender({ isLoadingMetadataTypes: true });
    expect(
      within(leftPanel).getByRole("button", { name: "Refresh" }).hasAttribute("disabled"),
    ).toBe(true);

    await rerender({ activeOrg: undefined, isLoadingMetadataTypes: false });
    expect(within(leftPanel).queryByRole("button", { name: "Refresh" })).toBeNull();
  });

  it("prioritizes loading state over metadata type load error", () => {
    renderExplorer({
      ...defaultProps,
      metadataTypes: [],
      visibleMetadataTypes: [],
      isLoadingMetadataTypes: true,
      metadataTypesError: "Previous failure",
    });

    expect(screen.getByText("Discovering metadata types")).toBeTruthy();
    expect(screen.queryByText("Previous failure")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("sorts the flat component list by a column, then reverses it", async () => {
    renderExplorer(defaultProps);
    const names = () =>
      Array.from(document.querySelectorAll(".component-link"), (link) => link.textContent?.trim());
    const sortByName = screen.getByRole("button", { name: /^Component/ });

    await fireEvent.click(sortByName);
    await fireEvent.click(sortByName);

    expect(names()).toEqual(["pkg__ManagedController", "AccountController"]);
  });
});
