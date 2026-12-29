/**
 * Renders the cart wizard against a fake `CartController` built from flat values,
 * so each test names only the state and callbacks it cares about.
 */
import { render } from "@testing-library/svelte";
import { tick } from "svelte";

import MetadataCartWizard from "../mainview/cart/MetadataCartWizard.svelte";
import type { CartController } from "../mainview/cart/cart-controller.svelte";
import { reactiveFake } from "./reactive-fake.svelte";

/** Test value names that differ from the controller members they stand in for. */
const MEMBER_NAMES: Record<string, string[]> = {
  isOpen: ["isCartOpen"],
  savedShoppingLists: ["savedMetadataShoppingLists"],
  skippedSavedListItems: ["lastSkippedSavedListItems"],
  isProductionLikeTarget: ["isProductionLikeTarget", "isCrossTargetProductionLike"],
  onSelectCompareTarget: ["selectCompareTarget"],
  onClose: ["closeMetadataCart"],
  onFinish: ["finishMetadataCartWorkflow"],
  onSaveList: ["saveCurrentCartAsSavedList"],
  onLoadSavedList: ["loadSavedShoppingList"],
  onRenameSavedList: ["renameSavedShoppingList"],
  onDeleteSavedList: ["deleteSavedShoppingList"],
  onExportSavedList: ["exportSavedShoppingListPackageXml"],
  onImportPackageXml: ["importSavedShoppingListPackageXml"],
  onClearCart: ["clearActiveOrgCart"],
  onRemoveStagedItem: ["removeStagedItem"],
  onSelectCartAction: ["selectCartAction"],
  onSetCartStep: ["setCartStep"],
  onContinueFromActions: ["continueFromCartActions"],
  onRunDelete: ["runDeleteFromCart"],
  onRunCompare: ["runCompareFromCart"],
  onDeployValidatedResult: ["deployValidatedResult"],
  onDeployValidatedCrossOrgResult: ["deployValidatedCrossOrgResult"],
  onOpenDeploymentStatusTargetOrg: ["openDeploymentStatusTargetOrg"],
  onOpenSpecificDeploymentStatus: ["openSpecificDeploymentStatus"],
  onCancelRunningDeploy: ["cancelRunningDeploy"],
};

function toMembers(values: object) {
  return Object.fromEntries(
    Object.entries(values).flatMap(([name, value]) =>
      (MEMBER_NAMES[name] ?? [name]).map((member) => [member, value]),
    ),
  );
}

export function renderWizard<T extends object>(values: T) {
  const cart = reactiveFake(toMembers(values));
  const view = render(MetadataCartWizard, { cart: cart as unknown as CartController });
  return {
    ...view,
    async rerender(changes: Partial<T>) {
      Object.assign(cart, toMembers(changes));
      await tick();
    },
  };
}
