import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import fastifyStatic from "@fastify/static";
import Fastify from "fastify";

import { ApiError } from "./api-error";
import { DeployService, type DeployServiceApi } from "./deploy-service";
import { FieldAccessService, type FieldAccessServiceApi } from "./field-access-service";
import { LwcService, type LwcServiceApi } from "./lwc-service";
import { MetadataService, type MetadataServiceApi } from "./metadata-service";
import { ObjectExplorerService, type ObjectExplorerServiceApi } from "./object-explorer-service";
import { OrgService, type OrgServiceApi } from "./org-service";
import { redactSecrets } from "./redact-secrets";
import { RestService, type RestServiceApi } from "./rest-service";
import { registerDeployRoutes } from "./routes/deploy-routes";
import { registerLwcRoutes } from "./routes/lwc-routes";
import { registerMetadataRoutes } from "./routes/metadata-routes";
import { registerObjectRoutes } from "./routes/object-routes";
import { registerOrgRoutes } from "./routes/org-routes";
import { registerRestRoutes } from "./routes/rest-routes";
import { registerScratchOrgRoutes } from "./routes/scratch-org-routes";
import { readDownloadTicket, registerSoqlRoutes } from "./routes/soql-routes";
import { ScratchOrgService, type ScratchOrgServiceApi } from "./scratch-org-service";
import { SoqlService, type SoqlServiceApi } from "./soql-service";

type ErrorPayload = {
  code: string;
  message: string;
};

type CreateAppOptions = {
  orgService?: OrgServiceApi;
  metadataService?: MetadataServiceApi;
  objectExplorerService?: ObjectExplorerServiceApi;
  fieldAccessService?: FieldAccessServiceApi;
  deployService?: DeployServiceApi;
  restService?: RestServiceApi;
  soqlService?: SoqlServiceApi;
  scratchOrgService?: ScratchOrgServiceApi;
  lwcService?: LwcServiceApi;
  serveStatic?: boolean;
  staticRootDir?: string;
  hostAllowlist?: string[];
  originAllowlist?: string[];
  sessionToken?: string;
  allowDevSessionBootstrap?: boolean;
};

const SECURITY_HEADERS: Record<string, string> = {
  "content-security-policy":
    "default-src 'self'; connect-src 'self' https://*.salesforce.com https://*.force.com https://*.lightning.force.com; style-src 'self' 'unsafe-inline'; img-src 'self' data:; script-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "permissions-policy": "geolocation=(), microphone=(), camera=(), payment=()",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
};

export function createApp(options: CreateAppOptions = {}) {
  const app = Fastify({
    logger: true,
  });
  const orgService = options.orgService ?? new OrgService();
  const metadataService = options.metadataService ?? new MetadataService();
  const objectExplorerService = options.objectExplorerService ?? new ObjectExplorerService();
  const fieldAccessService = options.fieldAccessService ?? new FieldAccessService();
  const soqlService = options.soqlService ?? new SoqlService();
  /** Forgets everything cached for an org after it may have changed. */
  const invalidateSource = (username: string) => {
    metadataService.invalidateComponentSource?.(username);
    soqlService.clearOrgCache?.(username);
  };
  const deployService =
    options.deployService ?? new DeployService({ onDeploySettled: invalidateSource });
  const restService = options.restService ?? new RestService();
  const scratchOrgService = options.scratchOrgService ?? new ScratchOrgService();
  const lwcService = options.lwcService ?? new LwcService();
  const sessionToken = options.sessionToken ?? randomBytes(32).toString("hex");
  const allowDevSessionBootstrap = options.allowDevSessionBootstrap === true;
  const configuredHostAllowlist = new Set(
    options.hostAllowlist?.map((host) => host.toLowerCase()) ?? [],
  );
  const configuredOriginAllowlist = new Set(options.originAllowlist ?? []);
  const tokenBuffer = Buffer.from(sessionToken, "utf8");
  const allowedApiMethods = new Set(["GET", "POST", "OPTIONS"]);

  app.addHook("onRequest", async (request, reply) => {
    const isApiRoute = request.routeOptions.url?.startsWith("/api/");
    if (isApiRoute && !allowedApiMethods.has(request.method)) {
      reply.code(405).send({
        code: "METHOD_NOT_ALLOWED",
        message: "HTTP method is not allowed for API routes.",
      });
      return;
    }

    const hostHeader = request.headers.host?.toLowerCase();
    const allowedHosts = getAllowedHosts(app, configuredHostAllowlist);
    if (!hostHeader || !allowedHosts.has(hostHeader)) {
      reply.code(403).send({ code: "INVALID_HOST", message: "Host header is not allowed." });
      return;
    }

    const originHeader = request.headers.origin;
    const allowedOrigins = getAllowedOrigins(app, configuredOriginAllowlist);
    if (originHeader && !allowedOrigins.has(originHeader)) {
      reply.code(403).send({ code: "INVALID_ORIGIN", message: "Origin is not allowed." });
      return;
    }

    if (!isApiRoute) {
      return;
    }
    if (
      allowDevSessionBootstrap &&
      request.method === "GET" &&
      request.routeOptions.url === "/api/session"
    ) {
      return;
    }

    // A browser download cannot send headers; the route redeems its ticket instead.
    if (
      request.method === "GET" &&
      request.routeOptions.url === "/api/soql/bulk/result" &&
      readDownloadTicket(request.query) !== undefined
    ) {
      return;
    }

    if (!hasMatchingSessionToken(request.headers["x-mavmeta-session"], tokenBuffer)) {
      reply
        .code(401)
        .send({ code: "INVALID_SESSION", message: "Invalid or missing session token." });
      return;
    }
  });

  app.addHook("onSend", async (request, reply, payload) => {
    reply.header("vary", "Origin");
    for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
      reply.header(key, value);
    }

    const originHeader = request.headers.origin;
    const allowedOrigins = getAllowedOrigins(app, configuredOriginAllowlist);
    if (originHeader && allowedOrigins.has(originHeader)) {
      reply.header("access-control-allow-origin", originHeader);
      reply.header("access-control-allow-headers", "content-type, x-mavmeta-session");
      reply.header("access-control-allow-methods", "GET, POST, OPTIONS");
    }

    return payload;
  });

  app.route({
    method: app.supportedMethods.filter((method) => !allowedApiMethods.has(method)),
    url: "/api/*",
    handler: () => {
      throw new ApiError(405, "METHOD_NOT_ALLOWED", "HTTP method is not allowed for API routes.");
    },
  });

  app.options("/api/*", async (request, reply) => {
    const originHeader = request.headers.origin;
    const allowedOrigins = getAllowedOrigins(app, configuredOriginAllowlist);
    if (originHeader && allowedOrigins.has(originHeader)) {
      reply.header("access-control-allow-origin", originHeader);
      reply.header("access-control-allow-headers", "content-type, x-mavmeta-session");
      reply.header("access-control-allow-methods", "GET, POST, OPTIONS");
    }
    reply.code(204).send();
  });

  if (allowDevSessionBootstrap) {
    app.get("/api/session", async (request, reply) => {
      const bootstrapHeader = request.headers["x-mavmeta-bootstrap"];
      if (bootstrapHeader !== "1") {
        reply.code(400).send({
          code: "INVALID_BOOTSTRAP",
          message: "Missing required bootstrap header.",
        });
        return;
      }
      reply.send({ token: sessionToken });
    });
  }

  app.setErrorHandler((error, request, reply) => {
    const statusCode =
      error instanceof ApiError
        ? error.statusCode
        : Number.isInteger((error as { statusCode?: number }).statusCode)
          ? ((error as { statusCode: number }).statusCode ?? 500)
          : 500;
    const payload: ErrorPayload = {
      code: error instanceof ApiError ? error.code : "INTERNAL_ERROR",
      message:
        error instanceof Error ? redactSecrets(error.message) : "Unexpected backend failure.",
    };

    if (statusCode >= 500) {
      const safeErrorMessage =
        error instanceof Error ? redactSecrets(error.message) : "Unexpected backend failure.";
      request.log.error({ err: { message: safeErrorMessage } }, "Internal server error");
    }

    reply.status(statusCode).send(payload);
  });

  app.get("/api/health", async () => ({ status: "ok" }));
  registerOrgRoutes(app, orgService, invalidateSource);
  registerMetadataRoutes(app, metadataService, invalidateSource);
  registerObjectRoutes(app, objectExplorerService, fieldAccessService, invalidateSource);
  registerDeployRoutes(app, deployService);
  registerRestRoutes(app, restService);
  registerSoqlRoutes(app, soqlService);
  registerLwcRoutes(app, lwcService, invalidateSource);
  registerScratchOrgRoutes(app, scratchOrgService);

  if (options.serveStatic) {
    const staticRoot = options.staticRootDir ?? resolve(process.cwd(), "dist");
    if (existsSync(staticRoot)) {
      const staticIndexHtml = injectSessionMetaIntoHtml(
        readFileSync(resolve(staticRoot, "index.html"), "utf8"),
        sessionToken,
      );
      void app.register(fastifyStatic, {
        root: staticRoot,
        prefix: "/",
        wildcard: false,
        index: false,
      });
      app.get("/*", async (request, reply) => {
        const requestedPath = request.params as { "*": string };
        if (requestedPath["*"].startsWith("api/")) {
          throw new ApiError(404, "NOT_FOUND", "Route not found.");
        }
        return reply.type("text/html; charset=utf-8").send(staticIndexHtml);
      });
    } else {
      app.log.warn(`Static root "${staticRoot}" does not exist.`);
    }
  }

  return app;
}

function hasMatchingSessionToken(
  requestToken: string | string[] | undefined,
  sessionTokenBuffer: Buffer,
): boolean {
  if (typeof requestToken !== "string") {
    return false;
  }
  const requestBuffer = Buffer.from(requestToken, "utf8");
  if (requestBuffer.length !== sessionTokenBuffer.length) {
    return false;
  }
  return timingSafeEqual(requestBuffer, sessionTokenBuffer);
}

function getAllowedHosts(app: ReturnType<typeof Fastify>, configured: Set<string>): Set<string> {
  const address = app.server.address();
  const allowed = new Set(configured);
  if (address && typeof address !== "string") {
    allowed.add(`127.0.0.1:${address.port}`);
    allowed.add(`localhost:${address.port}`);
  }
  return allowed;
}

function getAllowedOrigins(app: ReturnType<typeof Fastify>, configured: Set<string>): Set<string> {
  const address = app.server.address();
  const allowed = new Set(configured);
  if (address && typeof address !== "string") {
    allowed.add(`http://127.0.0.1:${address.port}`);
    allowed.add(`http://localhost:${address.port}`);
  }
  return allowed;
}

function injectSessionMetaIntoHtml(indexHtml: string, sessionToken: string): string {
  if (indexHtml.includes('name="MavMeta-session"')) {
    return indexHtml;
  }
  if (!indexHtml.includes("</head>")) {
    throw new Error("Static index.html is missing </head>; cannot inject session meta.");
  }
  const metaTag = `<meta name="MavMeta-session" content="${sessionToken}">`;
  return indexHtml.replace("</head>", `  ${metaTag}\n  </head>`);
}
