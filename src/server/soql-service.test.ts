import { Connection } from "@salesforce/core";
import { describe, expect, it, vi } from "vitest";

import { QUERY_MORE_ROW_BUDGET } from "../shared/soql";
import { SoqlService } from "./soql-service";

describe("SoqlService", () => {
  it("describeGlobal filters to queryable and sorts by label", async () => {
    const service = new SoqlService({
      connectionFactory: async () =>
        ({
          instanceUrl: "https://example.my.salesforce.com",
          getApiVersion: () => "62.0",
          describeGlobal: async () => ({
            sobjects: [
              { name: "Contact", label: "Contact", queryable: true, custom: false },
              { name: "ApexLog", label: "Apex Log", queryable: false, custom: false },
              {
                name: "ApprovalSubmissionFeed",
                label: "__MISSING LABEL__ PropertyFile - val ApprovalSubmission not found",
                queryable: true,
                custom: false,
              },
              {
                name: "__MISSING LABEL__ FakeApiName",
                label: "Missing label leaked into API name",
                queryable: true,
                custom: false,
              },
              { name: "Account", label: "Account", queryable: true, custom: false },
            ],
          }),
          describe: vi.fn(),
          query: vi.fn(),
          queryMore: vi.fn(),
          tooling: { describeGlobal: vi.fn(), describe: vi.fn(), query: vi.fn() },
        }) as never,
    });

    const response = await service.describeGlobal({ username: "u", api: "rest" });
    expect(response.sobjects.map((s) => s.apiName)).toEqual(["Account", "Contact"]);
  });

  it("validateQuery tooling uses LIMIT 1 fallback", async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ records: [], totalSize: 0, done: true }),
    });
    const service = new SoqlService({
      fetcher: fetcher as never,
      connectionFactory: async () =>
        ({
          instanceUrl: "https://example.my.salesforce.com",
          getApiVersion: () => "62.0",
          accessToken: "token",
          describeGlobal: vi.fn(),
          describe: vi.fn(),
          query: vi.fn(),
          queryMore: vi.fn(),
          tooling: { describeGlobal: vi.fn(), describe: vi.fn(), query: vi.fn() },
        }) as never,
    });

    const result = await service.validateQuery({
      username: "u",
      api: "tooling",
      soql: "SELECT Id FROM ApexClass",
    });
    expect(result).toEqual({ valid: true });
    expect(fetcher).toHaveBeenCalledWith(
      "https://example.my.salesforce.com/services/data/v62.0/tooling/query/?q=SELECT%20Id%20FROM%20ApexClass%20LIMIT%201",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("runQuery strips attributes and paginates", async () => {
    const service = new SoqlService({
      connectionFactory: async () =>
        ({
          instanceUrl: "https://example.my.salesforce.com",
          getApiVersion: () => "62.0",
          describeGlobal: vi.fn(),
          describe: vi.fn(),
          query: async () => ({
            records: [{ Id: "001", Name: "A", attributes: { type: "Account" } }],
            totalSize: 2,
            done: false,
            nextRecordsUrl: "/next",
          }),
          queryMore: async () => ({
            records: [{ Id: "002", Name: "B", attributes: { type: "Account" } }],
            totalSize: 2,
            done: true,
          }),
          tooling: { describeGlobal: vi.fn(), describe: vi.fn(), query: vi.fn() },
        }) as never,
    });

    const result = await service.runQuery({
      username: "u",
      api: "rest",
      soql: "SELECT Id, Name FROM Account",
      includeAllPages: true,
    });
    expect(result.records).toEqual([
      { Id: "001", Name: "A" },
      { Id: "002", Name: "B" },
    ]);
  });

  it("runQuery returns first page only when includeAllPages is not true", async () => {
    const service = new SoqlService({
      connectionFactory: async () =>
        ({
          instanceUrl: "https://example.my.salesforce.com",
          getApiVersion: () => "62.0",
          accessToken: "token",
          describeGlobal: vi.fn(),
          describe: vi.fn(),
          query: async () => ({
            records: [{ Id: "001", attributes: { type: "Account" } }],
            totalSize: 20000,
            done: false,
            nextRecordsUrl: "/next",
          }),
          queryMore: vi.fn(),
          tooling: { describeGlobal: vi.fn(), describe: vi.fn(), query: vi.fn() },
        }) as never,
    });

    const result = await service.runQuery({
      username: "u",
      api: "rest",
      soql: "SELECT Id FROM Account",
      includeAllPages: false,
    });
    expect(result.records).toEqual([{ Id: "001" }]);
    expect(result.nextRecordsUrl).toBe("/next");
  });

  it("runQuery can resume from nextRecordsUrl without rerunning page one", async () => {
    const query = vi.fn();
    const queryMore = vi
      .fn()
      .mockResolvedValueOnce({
        records: [{ Id: "002", attributes: { type: "Account" } }],
        totalSize: 2,
        done: false,
        nextRecordsUrl: "/next-2",
      })
      .mockResolvedValueOnce({
        records: [{ Id: "003", attributes: { type: "Account" } }],
        totalSize: 2,
        done: true,
      });

    const service = new SoqlService({
      connectionFactory: async () =>
        ({
          instanceUrl: "https://example.my.salesforce.com",
          getApiVersion: () => "62.0",
          accessToken: "token",
          describeGlobal: vi.fn(),
          describe: vi.fn(),
          query,
          queryMore,
          tooling: { describeGlobal: vi.fn(), describe: vi.fn(), query: vi.fn() },
        }) as never,
    });

    const result = await service.runQuery({
      username: "u",
      api: "rest",
      soql: "SELECT Id FROM Account",
      includeAllPages: true,
      nextRecordsUrl: "/next-1",
    });
    expect(query).not.toHaveBeenCalled();
    expect(queryMore).toHaveBeenCalledTimes(2);
    expect(result.records).toEqual([{ Id: "002" }, { Id: "003" }]);
  });

  it("preview query applies LIMIT cap", async () => {
    const query = vi.fn().mockResolvedValue({
      records: [{ Id: "001" }],
      totalSize: 12,
      done: true,
    });
    const service = new SoqlService({
      connectionFactory: async () =>
        ({
          instanceUrl: "https://example.my.salesforce.com",
          getApiVersion: () => "62.0",
          describeGlobal: vi.fn(),
          describe: vi.fn(),
          query,
          queryMore: vi.fn(),
          tooling: { describeGlobal: vi.fn(), describe: vi.fn(), query: vi.fn() },
        }) as never,
    });

    await service.runQuery({
      username: "u",
      api: "rest",
      soql: "SELECT Id FROM Account LIMIT 50",
      previewLimit: 25,
    });
    expect(query).toHaveBeenCalledWith("SELECT Id FROM Account LIMIT 25");
  });

  it("validateQuery tooling keeps FOR UPDATE valid with limit rewrite", async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ records: [], totalSize: 0, done: true }),
    });
    const service = new SoqlService({
      fetcher: fetcher as never,
      connectionFactory: async () =>
        ({
          instanceUrl: "https://example.my.salesforce.com",
          getApiVersion: () => "62.0",
          accessToken: "token",
          describeGlobal: vi.fn(),
          describe: vi.fn(),
          query: vi.fn(),
          queryMore: vi.fn(),
          tooling: { describeGlobal: vi.fn(), describe: vi.fn(), query: vi.fn() },
        }) as never,
    });

    await service.validateQuery({
      username: "u",
      api: "tooling",
      soql: "SELECT Id FROM Account FOR UPDATE",
    });
    expect(fetcher).toHaveBeenCalledWith(
      "https://example.my.salesforce.com/services/data/v62.0/tooling/query/?q=SELECT%20Id%20FROM%20Account%20LIMIT%201%20FOR%20UPDATE",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("runQuery tooling returns first batch when includeAllPages is true", async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        records: [{ Id: "001", attributes: { type: "DataType" } }],
        totalSize: 5000,
        done: false,
        nextRecordsUrl: "/services/data/v62.0/tooling/query/next",
      }),
    });
    const queryMore = vi.fn();
    const service = new SoqlService({
      fetcher: fetcher as never,
      connectionFactory: async () =>
        ({
          instanceUrl: "https://example.my.salesforce.com",
          getApiVersion: () => "62.0",
          accessToken: "token",
          describeGlobal: vi.fn(),
          describe: vi.fn(),
          query: vi.fn(),
          queryMore,
          tooling: { describeGlobal: vi.fn(), describe: vi.fn(), query: vi.fn() },
        }) as never,
    });

    const result = await service.runQuery({
      username: "u",
      api: "tooling",
      soql: "SELECT Id FROM DataType",
      includeAllPages: true,
    });
    expect(result.records).toEqual([{ Id: "001" }]);
    expect(result.done).toBe(false);
    expect(queryMore).not.toHaveBeenCalled();
  });

  it("clearOrgCache drops one org's describes, including in-flight results", async () => {
    let release: () => void = () => {};
    const describeGlobal = vi.fn().mockResolvedValue({ sobjects: [] });
    const describe = vi.fn().mockResolvedValue({ fields: [] });
    const service = new SoqlService({
      connectionFactory: async () => ({ describeGlobal, describe }) as never,
    });
    const load = async (username: string) => {
      await service.describeGlobal({ username, api: "rest" });
      await service.describeObject({ username, api: "rest", sobject: "Account" });
    };

    await load("a");
    await load("b");
    service.clearOrgCache("a");
    await load("a");
    await load("b");
    expect(describeGlobal).toHaveBeenCalledTimes(3);
    expect(describe).toHaveBeenCalledTimes(3);

    describe.mockImplementationOnce(
      () => new Promise((resolve) => (release = () => resolve({ fields: [] }))),
    );
    const request = { username: "a", api: "rest", sobject: "Contact" } as const;
    const pending = service.describeObject(request);
    await vi.waitFor(() => expect(describe).toHaveBeenCalledTimes(4));
    service.clearOrgCache("a");
    release();
    await pending;
    await service.describeObject(request);
    expect(describe).toHaveBeenCalledTimes(5);
  });
});

describe("SoqlService row budget", () => {
  const page = (records: number, totalSize: number, nextRecordsUrl?: string) => ({
    records: Array.from({ length: records }, () => ({ Id: "001" })),
    totalSize,
    done: !nextRecordsUrl,
    nextRecordsUrl,
  });

  function makeService(query: () => unknown, queryMore: () => unknown) {
    const connection = { query: vi.fn(query), queryMore: vi.fn(queryMore) };
    const service = new SoqlService({ connectionFactory: async () => connection as never });
    return { service, connection };
  }

  const request = { username: "u", api: "rest" as const, soql: "SELECT Id FROM Account" };

  it("refuses an oversized result before paging through it", async () => {
    const { service, connection } = makeService(
      () => page(2000, QUERY_MORE_ROW_BUDGET + 1, "/next"),
      () => page(0, 0),
    );

    await expect(service.runQuery({ ...request, includeAllPages: true })).rejects.toMatchObject({
      statusCode: 413,
      code: "RESULT_TOO_LARGE",
      message: expect.stringContaining("bulk export"),
    });
    expect(connection.queryMore).not.toHaveBeenCalled();
  });

  it("stops a resumed queryMore loop once the collected rows pass the budget", async () => {
    const { service, connection } = makeService(
      () => page(0, 0),
      () => page(QUERY_MORE_ROW_BUDGET / 2 + 1, 0, "/next"),
    );

    await expect(
      service.runQuery({ ...request, includeAllPages: true, nextRecordsUrl: "/next" }),
    ).rejects.toMatchObject({ code: "RESULT_TOO_LARGE" });
    expect(connection.queryMore).toHaveBeenCalledTimes(2);
  });

  it("allows a result that exactly fills the budget", async () => {
    const { service } = makeService(
      () => page(QUERY_MORE_ROW_BUDGET, QUERY_MORE_ROW_BUDGET),
      () => page(0, 0),
    );

    const result = await service.runQuery({ ...request, includeAllPages: true });
    expect(result.records).toHaveLength(QUERY_MORE_ROW_BUDGET);
  });
});

describe("SoqlService bulk query", () => {
  // A real SDK connection, so a change to what the service needs from it fails here.
  function realConnection(): Connection {
    const JsforceConnection = Object.getPrototypeOf(Connection) as new (config: {
      instanceUrl: string;
      accessToken: string;
    }) => Connection;
    const connection = new JsforceConnection({
      instanceUrl: "https://test.salesforce.com",
      accessToken: "not-a-real-token",
    });
    // The one member @salesforce/core adds on top of the jsforce connection.
    return Object.assign(connection, { getApiVersion: () => connection.version });
  }

  function makeService(...responses: Response[]) {
    const connection = realConnection();
    const fetcher = vi.fn<typeof fetch>();
    for (const response of responses) fetcher.mockResolvedValueOnce(response);
    const service = new SoqlService({
      connectionFactory: async () => connection,
      fetcher,
    });
    const base = `https://test.salesforce.com/services/data/v${connection.getApiVersion()}/jobs/query`;
    return { service, fetcher, base };
  }

  const username = "user@example.com";
  const jobId = "750000000000001AAA";

  async function readCsv(result: Promise<AsyncIterable<Uint8Array>>): Promise<string> {
    const chunks: Uint8Array[] = [];
    for await (const chunk of await result) chunks.push(chunk);
    return Buffer.concat(chunks).toString("utf8");
  }

  /** A page delivered in the given pieces, to split the header row across chunks. */
  function chunkedPage(chunks: string[], locator: string) {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
        controller.close();
      },
    });
    return new Response(body, { headers: { "sforce-locator": locator } });
  }

  it("drops a repeated header that arrives in several chunks", async () => {
    const { service } = makeService(
      chunkedPage(['"Id"\n"0', '01"\n'], "p2"),
      chunkedPage(['"I', 'd"', '\n"002"\n'], "p3"),
      chunkedPage(['"Id"\n', '"003"\n'], "null"),
    );

    await expect(readCsv(service.getBulkQueryResult({ username, jobId }))).resolves.toBe(
      '"Id"\n"001"\n"002"\n"003"\n',
    );
  });

  it("fails the stream when a later page fails, after a failing first page rejects", async () => {
    const { service } = makeService(
      new Response('"Id"\n"001"\n', { headers: { "sforce-locator": "next" } }),
      Response.json([{ message: "EXPIRED" }], { status: 404 }),
      Response.json([{ message: "NOT_FOUND" }], { status: 404 }),
    );

    await expect(readCsv(service.getBulkQueryResult({ username, jobId }))).rejects.toMatchObject({
      code: "BULK_QUERY_FAILED",
    });
    await expect(service.getBulkQueryResult({ username, jobId })).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it("starts a query job and returns its id without waiting for records", async () => {
    const { service, fetcher, base } = makeService(Response.json({ id: jobId }));

    await expect(
      service.startBulkQuery({ username, soql: "SELECT Id FROM Account" }),
    ).resolves.toEqual({ jobId });

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0][0])).toBe(base);
    expect(fetcher.mock.calls[0][1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ operation: "query", query: "SELECT Id FROM Account" }),
    });
  });

  it("reads job state and joins every result page under one header", async () => {
    const { service, fetcher, base } = makeService(
      Response.json({ state: "JobComplete", numberRecordsProcessed: 2 }),
      new Response('"Id"\n"001"\n', { headers: { "sforce-locator": "next" } }),
      new Response('"Id"\n"002"\n', { headers: { "sforce-locator": "null" } }),
    );

    await expect(service.getBulkQueryStatus({ username, jobId })).resolves.toEqual({
      jobId,
      state: "JobComplete",
      recordsProcessed: 2,
    });
    await expect(readCsv(service.getBulkQueryResult({ username, jobId }))).resolves.toBe(
      '"Id"\n"001"\n"002"\n',
    );
    expect(String(fetcher.mock.calls[2][0])).toBe(`${base}/${jobId}/results?locator=next`);
  });

  it("surfaces Salesforce errors and refuses a job id that would change the path", async () => {
    const { service, fetcher } = makeService(
      Response.json([{ message: "MALFORMED_QUERY" }], { status: 400 }),
    );

    await expect(service.startBulkQuery({ username, soql: "SELECT" })).rejects.toMatchObject({
      statusCode: 400,
      code: "BULK_QUERY_FAILED",
    });
    await expect(
      service.getBulkQueryStatus({ username, jobId: "../../sobjects" }),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
