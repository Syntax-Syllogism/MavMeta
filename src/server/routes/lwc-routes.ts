import type { FastifyInstance } from "fastify";

import type {
  DeployLwcBundleFileInput,
  DeployLwcBundleRequest,
  GetLwcBundleRequest,
  ListLwcBundlesRequest,
} from "../../shared/lwc";
import type { LwcServiceApi } from "../lwc-service";
import { field } from "../request-fields";
import type { InvalidateSource } from "./common";

const readLwcListBundlesRequest = field.object<ListLwcBundlesRequest>({
  orgUsername: field.string,
});

const readLwcGetBundleRequest = field.object<GetLwcBundleRequest>({
  orgUsername: field.string,
  bundleId: field.string,
});

const readLwcDeployBundleRequest = field.object<DeployLwcBundleRequest>({
  orgUsername: field.string,
  bundleId: field.string,
  expectedLastModifiedDate: field.string,
  force: field.flag,
  files: field.array((index) =>
    field.object<DeployLwcBundleFileInput>({
      path: field.string,
      source: field.text(`files[${index}].source`),
    }),
  ),
});

export function registerLwcRoutes(
  app: FastifyInstance,
  lwcService: LwcServiceApi,
  invalidateSource: InvalidateSource,
) {
  app.post("/api/lwc/bundles/list", async (request) =>
    lwcService.listBundles(readLwcListBundlesRequest(request.body)),
  );
  app.post("/api/lwc/bundles/get", async (request) =>
    lwcService.getBundle(readLwcGetBundleRequest(request.body)),
  );
  app.post("/api/lwc/bundles/deploy", async (request) => {
    const body = readLwcDeployBundleRequest(request.body);
    try {
      return await lwcService.deployBundle(body);
    } finally {
      invalidateSource(body.orgUsername);
    }
  });
}
