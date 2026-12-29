import type { FastifyInstance } from "fastify";

import type { AuthOrgRequest, OrgTarget, SetAliasRequest } from "../../shared/org";
import type { OrgServiceApi } from "../org-service";
import { field } from "../request-fields";
import { readUsernameTarget, type InvalidateSource } from "./common";

const readOrgTarget = field.object<OrgTarget>({
  startPath: field.refine(
    field.optionalString,
    (startPath) => startPath === undefined || startPath.startsWith("/"),
    'Field "startPath" must start with "/".',
  ),
  username: field.string,
});

const readAuthOrgRequest = field.object<AuthOrgRequest>({
  loginUrl: field.string,
  alias: field.optionalString,
});

const readSetAliasRequest = field.object<SetAliasRequest>({
  target: readUsernameTarget,
  alias: field.string,
});

export function registerOrgRoutes(
  app: FastifyInstance,
  orgService: OrgServiceApi,
  invalidateSource: InvalidateSource,
) {
  app.get("/api/orgs", async () => orgService.listOrgs());

  app.post("/api/orgs/active", async (request) =>
    orgService.setActiveOrg(readOrgTarget(request.body)),
  );
  app.post("/api/orgs/auth", async (request) => {
    const response = await orgService.authOrg(readAuthOrgRequest(request.body));
    if (response.org) invalidateSource(response.org.username);
    return response;
  });
  app.post("/api/orgs/reauth", async (request) => {
    const target = readOrgTarget(request.body);
    const response = await orgService.reauthOrg(target);
    invalidateSource(response.org?.username ?? target.username);
    return response;
  });
  app.post("/api/orgs/open", async (request) => orgService.openOrg(readOrgTarget(request.body)));
  app.post("/api/orgs/logout", async (request) =>
    orgService.logoutOrg(readOrgTarget(request.body)),
  );
  app.post("/api/orgs/alias", async (request) =>
    orgService.setAlias(readSetAliasRequest(request.body)),
  );
  app.post("/api/orgs/refresh", async (request) => {
    const target = readOrgTarget(request.body);
    const response = await orgService.refreshOrgStatus(target);
    invalidateSource(response.org?.username ?? target.username);
    return response;
  });
  app.post("/api/orgs/delete-scratch", async (request) =>
    orgService.deleteScratchOrg(readOrgTarget(request.body)),
  );
}
