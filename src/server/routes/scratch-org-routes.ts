import type { FastifyInstance } from "fastify";

import type { StartScratchOrgCreateRequest } from "../../shared/scratch-org";
import { field } from "../request-fields";
import type { ScratchOrgServiceApi } from "../scratch-org-service";
import { readOperationIdRequest } from "./common";

const readStartScratchOrgCreateRequest = field.object<StartScratchOrgCreateRequest>({
  devHubUsername: field.string,
  alias: field.optionalString,
  durationDays: field.integer,
  definition: field.record,
});

const readSnapshotsQuery = field.object<{ devHub: string }>({ devHub: field.string });

export function registerScratchOrgRoutes(
  app: FastifyInstance,
  scratchOrgService: ScratchOrgServiceApi,
) {
  app.post("/api/orgs/create-scratch/start", async (request) =>
    scratchOrgService.startCreate(readStartScratchOrgCreateRequest(request.body)),
  );
  app.post("/api/orgs/create-scratch/status", async (request) =>
    scratchOrgService.getStatus(readOperationIdRequest(request.body).operationId),
  );
  app.get("/api/orgs/snapshots", async (request) =>
    scratchOrgService.listSnapshots(readSnapshotsQuery(request.query).devHub),
  );
}
