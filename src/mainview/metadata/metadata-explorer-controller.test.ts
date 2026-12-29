import { describe, expect, it, vi } from "vitest";

import type { MetadataTypeSummary } from "../../shared/metadata";
import type { OrgSummary } from "../../shared/org";
import { MetadataExplorerController } from "./metadata-explorer-controller.svelte";
import { OrgMetadataLoader } from "./org-metadata-loader";

const org: OrgSummary = {
  username: "user@example.com",
  environment: "sandbox",
  isDefault: true,
  authStatus: "connected",
};
const apexClass: MetadataTypeSummary = {
  xmlName: "ApexClass",
  label: "Apex Class",
  childXmlNames: [],
  inFolder: false,
  metaFile: false,
};
const target = { username: org.username };

function setup() {
  const client = {
    listMetadataTypes: vi
      .fn()
      .mockResolvedValue({ target, types: [apexClass], apiVersion: "60.0" }),
    listMetadataComponents: vi.fn().mockResolvedValue({
      target,
      metadataType: "ApexClass",
      components: [{ fullName: "A", type: "ApexClass" }],
      errors: [{ scope: "folder", message: "denied" }],
    }),
    getComponentSource: vi.fn().mockResolvedValue({ source: "class A {}" }),
  };
  const state = { activeOrg: org as OrgSummary | undefined, shown: true };
  const orgMetadata = new OrgMetadataLoader(client);
  const setStatusMessage = vi.fn();
  const controller = new MetadataExplorerController({
    orgMetadata,
    getActiveOrg: () => state.activeOrg,
    isToolShown: () => state.shown,
    setStatusMessage,
  });
  return { client, state, orgMetadata, setStatusMessage, controller };
}

describe("MetadataExplorerController", () => {
  it("asks for an active org before loading anything", async () => {
    const { controller, client, state, setStatusMessage } = setup();
    state.activeOrg = undefined;

    await controller.loadMetadataTypes();

    expect(client.listMetadataTypes).not.toHaveBeenCalled();
    expect(setStatusMessage).toHaveBeenCalledWith(
      "Select an active org before discovering metadata.",
    );
  });

  it("serves types from the cache until a forced refresh", async () => {
    const { controller, client } = setup();

    await controller.loadMetadataTypes();
    await controller.loadMetadataTypes();
    expect(client.listMetadataTypes).toHaveBeenCalledTimes(1);
    expect(controller.metadataApiVersion).toBe("60.0");

    await controller.loadMetadataTypes(true);
    expect(client.listMetadataTypes).toHaveBeenLastCalledWith({ target, forceRefresh: true });
  });

  it("lists components, selects the first and loads its source once", async () => {
    const { controller, client } = setup();

    await controller.listMetadataComponents(apexClass);
    await controller.loadComponentSource();
    await controller.loadComponentSource();

    expect(controller.selectedMetadataComponentFullName).toBe("A");
    expect(controller.metadataComponentErrors).toEqual(["folder: denied"]);
    expect(controller.componentSource).toBe("class A {}");
    expect(client.getComponentSource).toHaveBeenCalledTimes(1);
  });

  it("drops a response that arrives after the org changed", async () => {
    const { controller, client, orgMetadata, state } = setup();
    let resolve!: (value: unknown) => void;
    client.listMetadataTypes.mockReturnValueOnce(new Promise((done) => (resolve = done)));

    const pending = controller.loadMetadataTypes();
    state.activeOrg = undefined;
    orgMetadata.reset();
    controller.handleOrgChange();
    resolve({ target, types: [apexClass] });
    await pending;

    expect(controller.metadataTypes).toEqual([]);
    expect(controller.isLoadingMetadataTypes).toBe(false);
    expect(orgMetadata.cachedTypes(org.username)).toBeUndefined();
  });

  it("relists a dropped listing when the hidden tool is shown again", async () => {
    const { controller, client, orgMetadata, state } = setup();
    await controller.loadMetadataTypes();
    await controller.listMetadataComponents(apexClass);

    state.shown = false;
    orgMetadata.clearCache(org.username);
    controller.handleOrgInvalidated(org.username);
    expect(controller.metadataComponents).toEqual([]);
    expect(client.listMetadataComponents).toHaveBeenCalledTimes(1);

    state.shown = true;
    controller.showTool();
    await vi.waitFor(() => expect(controller.metadataComponents).toHaveLength(1));
    expect(client.listMetadataComponents).toHaveBeenCalledTimes(2);
  });

  it("ignores an invalidation of another org", async () => {
    const { controller, client } = setup();
    await controller.listMetadataComponents(apexClass);

    controller.handleOrgInvalidated("other@example.com");

    expect(controller.metadataComponents).toHaveLength(1);
    expect(client.listMetadataComponents).toHaveBeenCalledTimes(1);
  });

  it("cancels a listing and explains a backend without the listing endpoint", async () => {
    const { controller, client, setStatusMessage } = setup();
    client.listMetadataComponents.mockReturnValueOnce(new Promise(() => {}));
    void controller.listMetadataComponents(apexClass);
    controller.cancelMetadataListing();
    expect(controller.isLoadingMetadataComponents).toBe(false);
    expect(setStatusMessage).toHaveBeenLastCalledWith("Component listing canceled.");

    client.listMetadataComponents.mockRejectedValueOnce(
      new Error("no handler for listMetadataComponents"),
    );
    await controller.listMetadataComponents(apexClass, true);
    expect(controller.metadataComponentErrors[0]).toContain("Restart MavMeta");
  });
});
