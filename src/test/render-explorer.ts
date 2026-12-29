/**
 * Renders the metadata explorer against a fake `MetadataExplorerController` and staging
 * callbacks built from flat values, so each test names only what it cares about.
 */
import { render } from "@testing-library/svelte";
import { tick } from "svelte";

import type { CartController } from "../mainview/cart/cart-controller.svelte";
import MetadataExplorer from "../mainview/metadata/MetadataExplorer.svelte";
import type { MetadataExplorerController } from "../mainview/metadata/metadata-explorer-controller.svelte";
import { reactiveFake } from "./reactive-fake.svelte";

/** Test value names that differ from the controller members they stand in for. */
const MEMBER_NAMES: Record<string, string> = {
  onLoadMetadataTypes: "loadMetadataTypes",
  onListMetadataComponents: "listMetadataComponents",
  onCancelMetadataListing: "cancelMetadataListing",
  onToggleMetadataGroup: "toggleMetadataGroup",
  onSelectMetadataComponent: "selectMetadataComponent",
  onLoadComponentSource: "loadComponentSource",
  onIsComponentStaged: "isComponentStaged",
  onToggleStagedItem: "toggleStagedItem",
  onToggleAllStagedItems: "toggleAllStagedItems",
};

type ExplorerValues = { activeOrg?: { alias?: string; username: string } };

function toMembers(values: object) {
  return Object.fromEntries(
    Object.entries(values)
      .filter(([name]) => name !== "activeOrg")
      .map(([name, value]) => [MEMBER_NAMES[name] ?? name, value]),
  );
}

export function renderExplorer<T extends ExplorerValues>(values: T) {
  // One object serves as both the controller and the staging callbacks.
  const fake = reactiveFake(toMembers(values));
  const view = render(MetadataExplorer, {
    activeOrg: values.activeOrg,
    metadata: fake as unknown as MetadataExplorerController,
    staging: fake as unknown as CartController,
  });
  return {
    ...view,
    async rerender(changes: Partial<T>) {
      Object.assign(fake, toMembers(changes));
      if ("activeOrg" in changes) await view.rerender({ activeOrg: changes.activeOrg });
      await tick();
    },
  };
}
