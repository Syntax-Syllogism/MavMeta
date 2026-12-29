/** Parsers and types used by more than one route module. */
import type { OrgTarget } from "../../shared/org";
import { field } from "../request-fields";

/** Forgets everything cached for an org after it may have changed. */
export type InvalidateSource = (username: string) => void;

/** `{ username }` for endpoints that act on an org's data and take no `startPath`. */
export const readUsernameTarget = field.object<OrgTarget>({
  username: field.string,
  startPath: field.omitted,
});

export const readOperationIdRequest = field.object<{ operationId: string }>({
  operationId: field.string,
});
