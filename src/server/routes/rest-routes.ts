import type { FastifyInstance } from "fastify";

import type { RestExecuteRequest } from "../../shared/rest";
import { field } from "../request-fields";
import type { RestServiceApi } from "../rest-service";

const readRestExecuteRequest = field.object<RestExecuteRequest>(
  {
    username: field.string,
    method: field.oneOf(
      ["GET", "POST", "PATCH", "DELETE"],
      'Field "method" must be GET, POST, PATCH, or DELETE.',
    ),
    path: field.string,
    body: field.optionalString,
    headers: field.optionalStringRecord,
  },
  // A missing field is reported ahead of an unsupported method.
  { username: field.string, method: field.string, path: field.string },
);

export function registerRestRoutes(app: FastifyInstance, restService: RestServiceApi) {
  app.post("/api/rest/execute", async (request) =>
    restService.executeRequest(readRestExecuteRequest(request.body)),
  );
}
