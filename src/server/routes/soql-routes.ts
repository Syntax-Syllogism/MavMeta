import { Readable } from "node:stream";

import type { FastifyInstance } from "fastify";

import type {
  BulkQueryResultRequest,
  BulkQueryStatusRequest,
  DescribeGlobalRequest,
  DescribeObjectRequest,
  RunQueryRequest,
  StartBulkQueryRequest,
  ValidateQueryRequest,
} from "../../shared/soql";
import { ApiError } from "../api-error";
import { DownloadTickets } from "../download-tickets";
import { field } from "../request-fields";
import type { SoqlServiceApi } from "../soql-service";

const readSoqlApi = field.oneOf(["rest", "tooling"], 'Field "api" must be "rest" or "tooling".');

const readSoqlDescribeGlobalRequest = field.object<DescribeGlobalRequest>({
  username: field.string,
  api: readSoqlApi,
  forceRefresh: field.flag,
});

const readSoqlDescribeObjectRequest = field.object<DescribeObjectRequest>({
  username: field.string,
  api: readSoqlApi,
  sobject: field.string,
  forceRefresh: field.flag,
});

const readSoqlValidateRequest = field.object<ValidateQueryRequest>({
  username: field.string,
  api: readSoqlApi,
  soql: field.string,
});

const readSoqlRunRequest = field.object<RunQueryRequest>({
  previewLimit: field.optionalPositiveInteger(
    'Field "previewLimit" must be a positive integer when provided.',
  ),
  includeAllPages: field.optionalBoolean(
    'Field "includeAllPages" must be a boolean when provided.',
  ),
  nextRecordsUrl: field.refine(
    field.optionalString,
    (url) => url === undefined || url.startsWith("/"),
    'Field "nextRecordsUrl" must start with "/".',
  ),
  username: field.string,
  api: readSoqlApi,
  soql: field.string,
});

const readSoqlBulkStartRequest = field.object<StartBulkQueryRequest>({
  username: field.string,
  soql: field.string,
});

const readSoqlBulkStatusRequest = field.object<BulkQueryStatusRequest>({
  username: field.string,
  jobId: field.string,
});

const readSoqlBulkResultRequest = field.object<BulkQueryResultRequest>({
  username: field.string,
  jobId: field.string,
});

/** The single-use ticket of a browser download, if the query carries one. */
export function readDownloadTicket(query: unknown): string | undefined {
  const ticket = (query as { ticket?: unknown } | null)?.ticket;
  return typeof ticket === "string" ? ticket : undefined;
}

export function registerSoqlRoutes(app: FastifyInstance, soqlService: SoqlServiceApi) {
  const bulkDownloadTickets = new DownloadTickets<BulkQueryResultRequest>();

  // A describe refresh drops only this service's cache: component source is unrelated.
  app.post("/api/soql/describe-global", async (request) => {
    const { forceRefresh, ...body } = readSoqlDescribeGlobalRequest(request.body);
    if (forceRefresh) soqlService.clearOrgCache?.(body.username);
    return soqlService.describeGlobal(body);
  });
  app.post("/api/soql/describe-object", async (request) => {
    const { forceRefresh, ...body } = readSoqlDescribeObjectRequest(request.body);
    if (forceRefresh) soqlService.clearOrgCache?.(body.username);
    return soqlService.describeObject(body);
  });
  app.post("/api/soql/validate", async (request) =>
    soqlService.validateQuery(readSoqlValidateRequest(request.body)),
  );
  app.post("/api/soql/run", async (request) =>
    soqlService.runQuery(readSoqlRunRequest(request.body)),
  );
  app.post("/api/soql/bulk/start", async (request) =>
    soqlService.startBulkQuery(readSoqlBulkStartRequest(request.body)),
  );
  app.post("/api/soql/bulk/status", async (request) =>
    soqlService.getBulkQueryStatus(readSoqlBulkStatusRequest(request.body)),
  );
  app.post("/api/soql/bulk/result/ticket", async (request) => ({
    ticket: bulkDownloadTickets.issue(readSoqlBulkResultRequest(request.body)),
  }));
  app.get("/api/soql/bulk/result", async (request, reply) => {
    const ticket = readDownloadTicket(request.query);
    let resultRequest: BulkQueryResultRequest;
    if (ticket === undefined) {
      resultRequest = readSoqlBulkResultRequest(request.query);
    } else {
      const redeemed = bulkDownloadTickets.redeem(ticket);
      if (!redeemed) {
        throw new ApiError(401, "INVALID_DOWNLOAD_TICKET", "Invalid or expired download link.");
      }
      resultRequest = redeemed;
      reply.header("content-disposition", "attachment");
    }
    const pages = await soqlService.getBulkQueryResult(resultRequest);
    // If a later page fails, Fastify destroys the response, so the download
    // fails instead of ending short and looking complete.
    return reply.type("text/csv; charset=utf-8").send(Readable.from(pages, { objectMode: false }));
  });
}
