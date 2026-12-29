import type { FastifyInstance } from "fastify";

import type {
  CrossOrgDiffComponentInput,
  CrossOrgDiffRequest,
  GetComponentSourceRequest,
  ListMetadataComponentsRequest,
  ListMetadataTypesRequest,
} from "../../shared/metadata";
import { validateMemberName } from "../metadata-name";
import type { MetadataServiceApi } from "../metadata-service";
import { field } from "../request-fields";
import { readUsernameTarget, type InvalidateSource } from "./common";

const MAX_COMPARE_COMPONENTS = 200;

const retrieveName = (label: string) =>
  field.checkedString(validateMemberName, `${label} is not a valid component name.`);

const readListMetadataTypesRequest = field.object<ListMetadataTypesRequest>({
  target: readUsernameTarget,
  forceRefresh: field.flag,
});

const readListMetadataComponentsRequest = field.object<ListMetadataComponentsRequest>({
  target: readUsernameTarget,
  forceRefresh: field.flag,
  metadataType: field.string,
  folder: field.optionalString,
  search: field.optionalString,
});

const readGetComponentSourceRequest = field.object<GetComponentSourceRequest>({
  target: readUsernameTarget,
  metadataType: field.string,
  fullName: retrieveName('Field "fullName"'),
  fileName: field.optionalString,
  folder: field.optionalString,
});

const readCrossOrgDiffRequest = field.object<CrossOrgDiffRequest>(
  {
    source: readUsernameTarget,
    target: readUsernameTarget,
    components: field.array((index) =>
      field.object<CrossOrgDiffComponentInput>({
        metadataType: field.string,
        fullName: retrieveName(`Component at index ${index}: fullName`),
        fileName: field.optionalString,
        folder: field.optionalString,
      }),
    ),
  },
  {
    source: field.anyObject,
    target: field.anyObject,
    // Each component is two retrieves inside one request.
    components: field.refine(
      field.anyArray,
      (components) => components.length <= MAX_COMPARE_COMPONENTS,
      `At most ${MAX_COMPARE_COMPONENTS} components can be compared at once.`,
    ),
  },
);

export function registerMetadataRoutes(
  app: FastifyInstance,
  metadataService: MetadataServiceApi,
  invalidateSource: InvalidateSource,
) {
  app.post("/api/metadata/types", async (request) => {
    const { forceRefresh, ...body } = readListMetadataTypesRequest(request.body);
    if (forceRefresh) invalidateSource(body.target.username);
    return metadataService.listMetadataTypes(body);
  });
  app.post("/api/metadata/components", async (request) => {
    const { forceRefresh, ...body } = readListMetadataComponentsRequest(request.body);
    if (forceRefresh) invalidateSource(body.target.username);
    return metadataService.listMetadataComponents(body);
  });
  app.post("/api/metadata/component-source", async (request) =>
    metadataService.getComponentSource(readGetComponentSourceRequest(request.body)),
  );
  app.post("/api/metadata/diff", async (request) =>
    metadataService.getCrossOrgComponentDiff(readCrossOrgDiffRequest(request.body)),
  );
}
