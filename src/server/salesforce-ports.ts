/**
 * Narrow service ports derived from the real Salesforce SDK types.
 *
 * Services depend on these ports so tests can supply small fakes, and every
 * production factory assigns the SDK `Connection` to a port without a cast. A
 * renamed or removed SDK method, or an incompatible argument, therefore fails
 * `npm run typecheck`. Where the SDK's own types cannot be satisfied, the gap
 * cast lives here, with a comment, and nowhere else.
 *
 * Method syntax is deliberate where a port uses a wider argument type than the
 * SDK (TypeScript compares method parameters bivariantly).
 */
import type { Connection, Org } from "@salesforce/core";

type Metadata = Connection["metadata"];
type RetrieveRequest = Parameters<Metadata["retrieve"]>[0];
type ListMetadataQueries = Parameters<Metadata["list"]>[0];

/** SDK calls return awaitable objects (`Query`, locators) that are not full `Promise`s. */

export type DeployMetadataApi = {
  deploy(...args: Parameters<Metadata["deploy"]>): PromiseLike<unknown>;
  checkDeployStatus(...args: Parameters<Metadata["checkDeployStatus"]>): PromiseLike<unknown>;
  cancelDeploy(...args: Parameters<Metadata["cancelDeploy"]>): PromiseLike<unknown>;
};

export type RetrieveLocator = {
  complete(): PromiseLike<{
    zipFile?: string;
    success?: boolean;
    errorMessage?: string | null;
    messages?: { problem?: string } | Array<{ problem?: string }> | null;
  }>;
  on?(event: "error", listener: (error: Error) => void): unknown;
  off?(event: "error", listener: (error: Error) => void): unknown;
  removeListener?(event: "error", listener: (error: Error) => void): unknown;
};

export type RetrieveMetadataApi = {
  pollInterval?: Metadata["pollInterval"];
  pollTimeout?: Metadata["pollTimeout"];
  retrieve(
    request: Omit<RetrieveRequest, "apiVersion" | "unpackaged"> & {
      // The SDK types apiVersion as a number; `getApiVersion()` returns a string
      // and the SOAP layer serializes either one.
      apiVersion?: RetrieveRequest["apiVersion"] | string;
      unpackaged?: {
        types: Array<{ name: string; members: string[] }>;
        version: string;
      } | null;
    },
  ): RetrieveLocator;
};

export type DeployConnection = {
  getApiVersion(): string;
  query(soql: string): PromiseLike<{ records?: Array<Record<string, unknown>> }>;
  metadata: DeployMetadataApi;
};

/** A connection that can also retrieve, as the source of a cross-org deploy must. */
export type RetrieveConnection = DeployConnection & {
  metadata: DeployMetadataApi & RetrieveMetadataApi;
};

export type MetadataConnection = {
  getApiVersion(): string;
  metadata: RetrieveMetadataApi & {
    describe(apiVersion: string): PromiseLike<unknown>;
    list(queries: ListMetadataQueries, apiVersion: string): PromiseLike<unknown>;
    read(type: string, fullNames: string[]): PromiseLike<unknown>;
  };
};

export type SessionPort = {
  instanceUrl: string;
  accessToken?: Connection["accessToken"];
  refreshAuth?: Connection["refreshAuth"];
};

export type QueryPage<TRecord = Record<string, unknown>> = {
  records: TRecord[];
  totalSize: number;
  done: boolean;
  nextRecordsUrl?: string;
};

export type ObjectExplorerConnection = SessionPort & {
  getApiVersion(): string;
  query(soql: string): PromiseLike<QueryPage>;
  metadata: {
    list(queries: ListMetadataQueries, apiVersion: string): PromiseLike<unknown>;
  };
};

export type FieldAccessConnection = {
  query<TRecord extends object>(soql: string): PromiseLike<Omit<QueryPage<TRecord>, "totalSize">>;
  queryMore<TRecord extends object>(
    url: string,
  ): PromiseLike<Omit<QueryPage<TRecord>, "totalSize">>;
};

export type LwcConnection = {
  tooling: {
    query(soql: string): PromiseLike<{ records: Array<Record<string, unknown>> }>;
    sobject(type: string): {
      update(data: Record<string, unknown>): PromiseLike<unknown>;
    };
  };
  metadata: DeployMetadataApi;
};

export type DescribeGlobalRaw = {
  sobjects?: Array<{
    name?: string;
    label?: string;
    custom?: boolean;
    queryable?: boolean;
    keyPrefix?: string | null;
  }>;
};

export type DescribeObjectRaw = {
  fields?: Array<{
    name?: string;
    label?: string;
    type?: string;
    length?: number;
    nillable?: boolean;
    filterable?: boolean;
    sortable?: boolean;
    picklistValues?: Array<{ value?: string }> | null;
    relationshipName?: string | null;
    referenceTo?: string[] | null;
  }>;
};

type DescribeAndQuery = {
  describeGlobal(): PromiseLike<DescribeGlobalRaw>;
  describe(sobjectName: string): PromiseLike<DescribeObjectRaw>;
  query(soql: string): PromiseLike<QueryPage>;
};

export type SoqlConnection = SessionPort &
  DescribeAndQuery & {
    getApiVersion(): string;
    queryMore(nextRecordsUrl: string): PromiseLike<QueryPage>;
    tooling: DescribeAndQuery;
  };

export type OrgQueryConnection = {
  instanceUrl: string;
  query?: (query: string) => PromiseLike<{
    totalSize?: number;
    records?: Array<Record<string, unknown>>;
  }>;
};

/**
 * SDK gap: `Org.connection` is not public, but it is the fallback when an `Org`
 * cannot hand out a queryable connection through `getConnection()`.
 */
export function readOrgConnectionField(org: Org): OrgQueryConnection | undefined {
  return (org as unknown as { connection?: OrgQueryConnection }).connection;
}
