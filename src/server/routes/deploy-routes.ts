import type { FastifyInstance } from "fastify";

import type {
  DeployJobRequest,
  HitListComponentInput,
  StartCrossOrgDeployRequest,
  StartDestructiveDeployRequest,
} from "../../shared/deploy";
import type { DeployServiceApi } from "../deploy-service";
import { validateMemberName } from "../metadata-name";
import { field } from "../request-fields";
import { readOperationIdRequest, readUsernameTarget } from "./common";

const readDeployMode = field.oneOf(
  ["validate", "deploy"],
  'Field "mode" must be "validate" or "deploy".',
);

const readDeployComponents = field.array((index) =>
  field.object<HitListComponentInput>({
    metadataType: field.string,
    fullName: field.checkedString(
      validateMemberName,
      `Component at index ${index} has invalid fullName.`,
    ),
  }),
);

const readStartDestructiveDeployRequest = field.object<StartDestructiveDeployRequest>(
  { mode: readDeployMode, components: readDeployComponents, target: readUsernameTarget },
  { target: field.anyObject },
);

const readStartCrossOrgDeployRequest = field.object<StartCrossOrgDeployRequest>(
  {
    mode: readDeployMode,
    components: readDeployComponents,
    source: readUsernameTarget,
    target: readUsernameTarget,
  },
  { source: field.anyObject, target: field.anyObject },
);

const readDeployJobRequest = field.object<DeployJobRequest>({
  jobId: field.refine(
    field.string,
    (jobId) => /^0Af[a-zA-Z0-9]{12,15}$/.test(jobId),
    'Field "jobId" must be a Salesforce deploy job ID.',
  ),
  orgUsername: field.string,
});

export function registerDeployRoutes(app: FastifyInstance, deployService: DeployServiceApi) {
  app.post("/api/deploy/start", async (request) =>
    deployService.startDestructiveDeploy(readStartDestructiveDeployRequest(request.body)),
  );
  app.post("/api/deploy/status", async (request) =>
    deployService.getDestructiveDeployStatus(readOperationIdRequest(request.body).operationId),
  );
  app.post("/api/deploy/cancel", async (request) =>
    deployService.cancelDestructiveDeploy(readOperationIdRequest(request.body).operationId),
  );
  app.post("/api/deploy/job/status", async (request) =>
    deployService.getDeployJobStatus(readDeployJobRequest(request.body)),
  );
  app.post("/api/deploy/job/cancel", async (request) =>
    deployService.cancelDeployJob(readDeployJobRequest(request.body)),
  );
  app.post("/api/deploy/cross-org/start", async (request) =>
    deployService.startCrossOrgDeploy(readStartCrossOrgDeployRequest(request.body)),
  );
  app.post("/api/deploy/cross-org/status", async (request) =>
    deployService.getCrossOrgDeployStatus(readOperationIdRequest(request.body).operationId),
  );
  app.post("/api/deploy/cross-org/cancel", async (request) =>
    deployService.cancelCrossOrgDeploy(readOperationIdRequest(request.body).operationId),
  );
}
