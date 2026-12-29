/** Object Manager and field access routes. */
import type { FastifyInstance } from "fastify";

import type { FieldAccessRequest } from "../../shared/field-access";
import type {
  ListObjectChildrenRequest,
  ListObjectsPageRequest,
  ListObjectsRequest,
} from "../../shared/object-explorer";
import type { FieldAccessServiceApi } from "../field-access-service";
import type { ObjectExplorerServiceApi } from "../object-explorer-service";
import { field } from "../request-fields";
import { readUsernameTarget, type InvalidateSource } from "./common";

const MAX_OBJECT_PAGE_SIZE = 200;

const readListObjectsRequest = field.object<ListObjectsRequest>({ target: readUsernameTarget });

const readListObjectsPageRequest = field.object<ListObjectsPageRequest>(
  {
    limit: field.optionalPositiveInteger(
      `Field "limit" must be an integer between 1 and ${MAX_OBJECT_PAGE_SIZE}.`,
      MAX_OBJECT_PAGE_SIZE,
    ),
    target: readUsernameTarget,
    cursor: field.blankableString,
    search: field.blankableString,
    forceRefresh: field.flag,
  },
  { target: field.anyObject },
);

const readListObjectChildrenRequest = field.object<ListObjectChildrenRequest>({
  target: readUsernameTarget,
  objectApiName: field.string,
});

const readFieldAccessRequest = field.object<FieldAccessRequest>({
  target: readUsernameTarget,
  sobjectType: field.string,
  fieldFullName: field.string,
});

export function registerObjectRoutes(
  app: FastifyInstance,
  objectExplorerService: ObjectExplorerServiceApi,
  fieldAccessService: FieldAccessServiceApi,
  invalidateSource: InvalidateSource,
) {
  app.post("/api/objects/list", async (request) =>
    objectExplorerService.listObjects(readListObjectsRequest(request.body)),
  );
  app.post("/api/objects/list-page", async (request) => {
    const { forceRefresh, ...body } = readListObjectsPageRequest(request.body);
    if (forceRefresh) invalidateSource(body.target.username);
    return objectExplorerService.listObjectsPage(body);
  });
  app.post("/api/objects/children", async (request) =>
    objectExplorerService.listObjectChildren(readListObjectChildrenRequest(request.body)),
  );
  app.post("/api/fields/access", async (request) =>
    fieldAccessService.resolve(readFieldAccessRequest(request.body)),
  );
}
