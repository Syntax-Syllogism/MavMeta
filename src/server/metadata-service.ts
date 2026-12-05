import path from "node:path";
import JSZip from "jszip";
import { createSalesforceConnection } from "./salesforce-connection";
import { ApiError } from "./api-error";
import { redactSecrets } from "./redact-secrets";

import type {
  CrossOrgDiffRequest,
  CrossOrgDiffResponse,
  DiffComponentState,
  ListMetadataComponentsRequest,
  ListMetadataComponentsResponse,
  ListMetadataTypesRequest,
  ListMetadataTypesResponse,
  MetadataComponentSummary,
  MetadataTypeSummary,
  GetComponentSourceRequest,
  GetComponentSourceResponse,
} from "../shared/metadata";

const MAX_CACHE_ENTRIES = 50;

type SourceFile = { path: string; content: string };
type RetrievedSource = { files?: SourceFile[]; error?: string };
type CacheEntry = { source: string; truncated: boolean; apiVersion: string };

type SalesforceMetadataObject = {
  xmlName?: string;
  directoryName?: string;
  suffix?: string;
  childXmlNames?: string | string[];
  inFolder?: boolean;
  metaFile?: boolean;
};

type SalesforceDescribeMetadataResult = {
  metadataObjects?: SalesforceMetadataObject[];
};

type SalesforceListMetadataQuery = {
  type: string;
  folder?: string;
};

type JsforceRetrieveLocator = {
  complete(): Promise<{
    zipFile?: string;
    success?: boolean;
    errorMessage?: string;
    messages?: { problem?: string } | Array<{ problem?: string }>;
  }>;
  on?(event: "error", listener: (error: Error) => void): unknown;
  off?(event: "error", listener: (error: Error) => void): unknown;
};

type JsforceConnection = {
  getApiVersion(): string;
  metadata: {
    describe(apiVersion: string): Promise<unknown>;
    list(queries: SalesforceListMetadataQuery[], apiVersion: string): Promise<unknown>;
    read(type: string, fullNames: string[]): Promise<unknown>;
    retrieve(request: {
      apiVersion: string | number;
      unpackaged: { types: Array<{ name: string; members: string[] }>; version: string | number };
    }): JsforceRetrieveLocator;
  };
};

type SalesforceFileProperties = {
  fullName?: string;
  type?: string;
  id?: string;
  fileName?: string;
  folder?: string;
  parentName?: string;
  namespacePrefix?: string;
  manageableState?: string;
  label?: string;
  developerName?: string;
  createdByName?: string;
  createdDate?: string;
  lastModifiedByName?: string;
  lastModifiedDate?: string;
};

export type MetadataServiceApi = {
  listMetadataTypes(request: ListMetadataTypesRequest): Promise<ListMetadataTypesResponse>;
  listMetadataComponents(
    request: ListMetadataComponentsRequest,
  ): Promise<ListMetadataComponentsResponse>;
  getComponentSource(request: GetComponentSourceRequest): Promise<GetComponentSourceResponse>;
  invalidateComponentSource?(username: string): void;
  getCrossOrgComponentDiff(request: CrossOrgDiffRequest): Promise<CrossOrgDiffResponse>;
};

export class MetadataService implements MetadataServiceApi {
  private readonly componentSourceCache = new Map<string, CacheEntry>();
  private sourceCacheGeneration = 0;

  invalidateComponentSource(username: string) {
    this.sourceCacheGeneration++;
    for (const key of this.componentSourceCache.keys()) {
      if (key.startsWith(`${username}:`)) this.componentSourceCache.delete(key);
    }
  }

  async listMetadataTypes(request: ListMetadataTypesRequest): Promise<ListMetadataTypesResponse> {
    const connection = await this.getConnection(request.target.username);
    const apiVersion = connection.getApiVersion();
    const describeResult = (await connection.metadata.describe(
      apiVersion,
    )) as SalesforceDescribeMetadataResult;

    return {
      target: request.target,
      apiVersion,
      types: toMetadataTypes(describeResult),
    };
  }

  async listMetadataComponents(
    request: ListMetadataComponentsRequest,
  ): Promise<ListMetadataComponentsResponse> {
    const connection = await this.getConnection(request.target.username);
    const apiVersion = connection.getApiVersion();
    let componentsRaw: unknown[];
    try {
      componentsRaw = await this.listMetadataRecords(request, connection, apiVersion);
    } catch (error) {
      // Salesforce rejects listMetadata for some types (e.g. ContentWorkspace
      // queries a column the entity lacks). Report it against the type rather
      // than failing the request; session and other faults still throw.
      const message = readTypeListingFault(error);
      if (message === undefined) throw error;
      return {
        target: request.target,
        metadataType: request.metadataType,
        apiVersion,
        components: [],
        errors: [{ scope: "listMetadata", message }],
      };
    }
    const normalizedSearch = request.search?.trim().toLowerCase();
    const components = componentsRaw
      .map((record) => toMetadataComponentSummary(record, request.metadataType))
      .filter((component): component is MetadataComponentSummary => component !== undefined)
      .filter((component) => matchesMetadataComponentSearch(component, normalizedSearch))
      .sort(compareMetadataComponents);

    return {
      target: request.target,
      metadataType: request.metadataType,
      apiVersion,
      components,
      errors: [],
    };
  }

  private async getConnection(username: string): Promise<JsforceConnection> {
    return (await createSalesforceConnection(username)) as unknown as JsforceConnection;
  }

  private async listMetadataRecords(
    request: ListMetadataComponentsRequest,
    connection: JsforceConnection,
    apiVersion: string,
  ): Promise<unknown[]> {
    if (request.folder) {
      return toArray(
        await connection.metadata.list(
          [{ type: request.metadataType, folder: request.folder }],
          apiVersion,
        ),
      );
    }

    const folderType = getFolderMetadataType(request.metadataType);
    if (!folderType) {
      return toArray(await connection.metadata.list([{ type: request.metadataType }], apiVersion));
    }

    const folderRecords = toArray(
      await connection.metadata.list([{ type: folderType }], apiVersion),
    );
    const folderNames = folderRecords
      .map((record) => readStringField(record, "fullName"))
      .filter((folder): folder is string => folder !== undefined);
    const grouped = await Promise.all(
      folderNames.map((folder) =>
        connection.metadata.list([{ type: request.metadataType, folder }], apiVersion),
      ),
    );

    return grouped.flatMap((value) => toArray(value));
  }

  async getComponentSource(
    request: GetComponentSourceRequest,
  ): Promise<GetComponentSourceResponse> {
    const { target, metadataType, fullName } = request;
    const cacheKey = `${target.username}:${metadataType}:${fullName}`;
    const identity = { target, metadataType, fullName };
    const cached = this.componentSourceCache.get(cacheKey);
    if (cached) return { ...identity, ...cached };
    const generation = this.sourceCacheGeneration;

    try {
      const connection = await this.getConnection(target.username);
      const apiVersion = connection.getApiVersion();
      const files = await this.retrieveInMemory(connection, metadataType, fullName, apiVersion);
      if (!files) {
        return {
          ...identity,
          error: { message: "Component not found.", scope: "component-source" },
        };
      }
      const entry = { ...displaySource(files), apiVersion };

      if (generation === this.sourceCacheGeneration) {
        if (this.componentSourceCache.size >= MAX_CACHE_ENTRIES) {
          const firstKey = this.componentSourceCache.keys().next().value;
          if (firstKey !== undefined) this.componentSourceCache.delete(firstKey);
        }
        this.componentSourceCache.set(cacheKey, entry);
      }
      return { ...identity, ...entry };
    } catch (error) {
      return {
        ...identity,
        error: { message: sourceErrorMessage(error), scope: "component-source" },
      };
    }
  }

  async getCrossOrgComponentDiff(request: CrossOrgDiffRequest): Promise<CrossOrgDiffResponse> {
    const sourceUsername = request.source.username;
    const targetUsername = request.target.username;

    if (sourceUsername === targetUsername) {
      throw new ApiError(
        400,
        "INVALID_REQUEST",
        "Source and target orgs must be different for metadata diff.",
      );
    }

    const sourceConnection = await this.requireAuthenticatedOrg(sourceUsername, "Source");
    const targetConnection = await this.requireAuthenticatedOrg(targetUsername, "Target");

    const results = await Promise.all(
      request.components.map(async ({ metadataType, fullName, fileName }) => {
        const retrieve = async (connection: JsforceConnection): Promise<RetrievedSource> => {
          try {
            const files = await this.retrieveInMemory(
              connection,
              metadataType,
              fullName,
              connection.getApiVersion(),
            );
            return { files };
          } catch (error) {
            const message = sourceErrorMessage(error);
            return isLikelyMissingComponentError(message) ? {} : { error: message };
          }
        };
        const [source, target] = await Promise.all([
          retrieve(sourceConnection),
          retrieve(targetConnection),
        ]);
        return {
          metadataType,
          fullName,
          fileName,
          state: resolveDiffState(source, target),
          sourceXml: source.files && displaySource(source.files).source,
          targetXml: target.files && displaySource(target.files).source,
          message: source.error ?? target.error,
        };
      }),
    );

    return { source: request.source, target: request.target, results };
  }

  private async requireAuthenticatedOrg(username: string, orgRole: "Source" | "Target") {
    try {
      return await this.getConnection(username);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(
        400,
        "ORG_NOT_AUTHENTICATED",
        `${orgRole} org is no longer authenticated. Re-authenticate it before comparing or deploying.`,
      );
    }
  }

  private async retrieveInMemory(
    connection: JsforceConnection,
    metadataType: string,
    fullName: string,
    apiVersion: string,
  ): Promise<SourceFile[] | undefined> {
    let retrieveError: unknown;
    try {
      const locator = connection.metadata.retrieve({
        apiVersion,
        unpackaged: { types: [{ name: metadataType, members: [fullName] }], version: apiVersion },
      });
      const onError = (error: Error) => {
        retrieveError = error;
      };
      locator.on?.("error", onError);
      try {
        const status = await locator.complete();
        const messages = Array.isArray(status.messages) ? status.messages : [status.messages];
        const problem =
          status.errorMessage ??
          messages
            .map((message) => message?.problem)
            .filter(Boolean)
            .join("; ");
        if (status.zipFile) {
          const files = await this.extractFromZipBuffer(Buffer.from(status.zipFile, "base64"));
          if (files.length && status.success !== false) return files;
        }
        if (problem || status.success === false) {
          retrieveError = new Error(problem || "Salesforce metadata retrieve failed.");
        }
      } finally {
        locator.off?.("error", onError);
      }
    } catch (error) {
      retrieveError = error;
    }

    // Only retrieve can supply code files for these metadata types.
    const codeTypes = [
      "ApexClass",
      "ApexTrigger",
      "ApexComponent",
      "ApexPage",
      "AuraDefinitionBundle",
      "LightningComponentBundle",
    ];
    if (!codeTypes.includes(metadataType)) {
      try {
        const result = await connection.metadata.read(metadataType, [fullName]);
        const record = Array.isArray(result) ? result[0] : result;
        if (isObjectRecord(record) && Object.keys(record).length > 0) {
          return [{ path: "", content: this.serializeToXml(metadataType, record) }];
        }
      } catch (error) {
        if (!isLikelyMissingComponentError(sourceErrorMessage(error))) throw error;
      }
    }
    if (retrieveError && !isLikelyMissingComponentError(sourceErrorMessage(retrieveError))) {
      throw retrieveError;
    }
  }

  private async extractFromZipBuffer(zipBuffer: Buffer): Promise<SourceFile[]> {
    const zip = await JSZip.loadAsync(zipBuffer);
    // The retrieve manifest requests one component. Keep its companion and bundle files.
    return Promise.all(
      Object.keys(zip.files)
        .sort()
        .flatMap((name) => {
          const entry = zip.files[name];
          const filePath = name.startsWith("unpackaged/") ? name.slice("unpackaged/".length) : name;
          if (
            entry.dir ||
            !isSafeZipEntryPath(name) ||
            !isSafeZipEntryPath(entry.unsafeOriginalName ?? name) ||
            filePath === "package.xml"
          )
            return [];
          return [entry.async("string").then((content) => ({ path: filePath, content }))];
        }),
    );
  }

  private serializeToXml(
    metadataType: string,
    metadata: Record<string, unknown> | undefined,
  ): string {
    // Simple XML serialization fallback
    const header = '<?xml version="1.0" encoding="UTF-8"?>\n';
    const rootStart = `<${metadataType} xmlns="http://soap.sforce.com/2006/04/metadata">\n`;
    const rootEnd = `</${metadataType}>`;

    const body = this.objectToXml(metadata, 1);
    return header + rootStart + body + rootEnd;
  }

  private objectToXml(obj: unknown, indent: number): string {
    let xml = "";
    const padding = "    ".repeat(indent);
    if (!isObjectRecord(obj)) {
      return xml;
    }

    for (const [key, value] of Object.entries(obj)) {
      if (key === "$" || key === "@" || key === "xmlns") continue;

      if (value === null || value === undefined) continue;

      if (Array.isArray(value)) {
        for (const item of value) {
          xml += `${padding}<${key}>\n${this.objectToXml(item, indent + 1)}${padding}</${key}>\n`;
        }
      } else if (typeof value === "object") {
        xml += `${padding}<${key}>\n${this.objectToXml(value, indent + 1)}${padding}</${key}>\n`;
      } else {
        xml += `${padding}<${key}>${this.escapeXml(String(value))}</${key}>\n`;
      }
    }

    return xml;
  }

  private escapeXml(unsafe: string): string {
    return unsafe.replace(/[<>&"']/g, (c) => {
      switch (c) {
        case "<":
          return "&lt;";
        case ">":
          return "&gt;";
        case "&":
          return "&amp;";
        case '"':
          return "&quot;";
        case "'":
          return "&apos;";
        default:
          return c;
      }
    });
  }
}

function getFolderMetadataType(metadataType: string): string | undefined {
  const folderTypes: Record<string, string> = {
    Dashboard: "DashboardFolder",
    Document: "DocumentFolder",
    EmailTemplate: "EmailFolder",
    Report: "ReportFolder",
  };

  return folderTypes[metadataType];
}

function toMetadataTypes(describeResult: SalesforceDescribeMetadataResult): MetadataTypeSummary[] {
  return (describeResult.metadataObjects ?? [])
    .filter(hasXmlName)
    .map((metadataObject) => ({
      xmlName: metadataObject.xmlName,
      label: toTypeLabel(metadataObject.xmlName),
      directoryName: metadataObject.directoryName,
      suffix: metadataObject.suffix,
      childXmlNames: toChildXmlNames(metadataObject.childXmlNames),
      inFolder: metadataObject.inFolder ?? false,
      metaFile: metadataObject.metaFile ?? false,
    }))
    .sort((left, right) => left.label.localeCompare(right.label));
}

function toMetadataComponentSummary(
  record: unknown,
  defaultType: string,
): MetadataComponentSummary | undefined {
  if (!isObjectRecord(record)) {
    return undefined;
  }

  const fullName = readStringField(record, "fullName");
  if (!fullName) {
    return undefined;
  }

  return {
    fullName,
    type: readStringField(record, "type") ?? defaultType,
    id: readStringField(record, "id"),
    fileName: readStringField(record, "fileName"),
    folder: readStringField(record, "folder") ?? deriveFolder(fullName),
    parentName: readStringField(record, "parentName") ?? deriveParentName(fullName),
    namespacePrefix: readStringField(record, "namespacePrefix"),
    manageableState: readStringField(record, "manageableState"),
    label: readStringField(record, "label"),
    developerName: readStringField(record, "developerName"),
    createdByName: readStringField(record, "createdByName"),
    createdDate: readStringField(record, "createdDate"),
    lastModifiedByName: readStringField(record, "lastModifiedByName"),
    lastModifiedDate: readStringField(record, "lastModifiedDate"),
    raw: record,
  };
}

function matchesMetadataComponentSearch(
  component: MetadataComponentSummary,
  normalizedSearch: string | undefined,
): boolean {
  if (!normalizedSearch) {
    return true;
  }

  return [
    component.fullName,
    component.label,
    component.developerName,
    component.fileName,
    component.folder,
    component.parentName,
    component.namespacePrefix,
  ]
    .filter((value): value is string => value !== undefined)
    .some((value) => value.toLowerCase().includes(normalizedSearch));
}

function deriveFolder(fullName: string): string | undefined {
  const slashIndex = fullName.indexOf("/");
  return slashIndex > 0 ? fullName.slice(0, slashIndex) : undefined;
}

function deriveParentName(fullName: string): string | undefined {
  const dotIndex = fullName.indexOf(".");
  return dotIndex > 0 ? fullName.slice(0, dotIndex) : undefined;
}

function compareMetadataComponents(
  left: MetadataComponentSummary,
  right: MetadataComponentSummary,
) {
  const leftTimestamp = toTimestamp(left.lastModifiedDate);
  const rightTimestamp = toTimestamp(right.lastModifiedDate);

  if (leftTimestamp !== rightTimestamp) {
    return rightTimestamp - leftTimestamp;
  }

  return left.fullName.localeCompare(right.fullName);
}

function toTimestamp(value: string | undefined) {
  if (!value) {
    return Number.NEGATIVE_INFINITY;
  }

  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}

function readStringField(record: unknown, fieldName: keyof SalesforceFileProperties) {
  if (!isObjectRecord(record)) {
    return undefined;
  }

  const value = record[fieldName];
  return typeof value === "string" && value.trim() ? value : undefined;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSafeZipEntryPath(entryPath: string) {
  const sanitized = entryPath.replaceAll("\\", "/");
  if (sanitized.startsWith("/") || sanitized.includes("\0")) {
    return false;
  }
  if (sanitized.split("/").some((segment) => segment === "..")) {
    return false;
  }
  const normalized = path.posix.normalize(sanitized);
  if (normalized.startsWith("../") || normalized === "..") {
    return false;
  }
  return !normalized.split("/").some((segment) => segment === "..");
}

function toArray(value: unknown): unknown[] {
  if (Array.isArray(value)) {
    return value;
  }

  return value === undefined || value === null ? [] : [value];
}

function hasXmlName(
  metadataObject: SalesforceMetadataObject,
): metadataObject is SalesforceMetadataObject & { xmlName: string } {
  return typeof metadataObject.xmlName === "string" && metadataObject.xmlName !== "";
}

function toChildXmlNames(childXmlNames: string | string[] | undefined): string[] {
  if (childXmlNames === undefined) {
    return [];
  }

  return Array.isArray(childXmlNames) ? childXmlNames : [childXmlNames];
}

function toTypeLabel(xmlName: string): string {
  return xmlName.replace(/([a-z0-9])([A-Z])/g, "$1 $2");
}

function normalizeXmlForDiff(value: string) {
  return value.replace(/\r\n/g, "\n").trim();
}

function displaySource(files: SourceFile[]) {
  const text =
    files.length === 1
      ? files[0].content
      : files.map(({ path, content }) => `--- ${path} ---\n${content}`).join("\n\n");
  const lines = text.split("\n");
  const truncated = lines.length > 1000;
  const source = truncated ? lines.slice(0, 1000).join("\n") + "\n... (truncated)" : text;
  return { source, truncated };
}

function resolveDiffState(source: RetrievedSource, target: RetrievedSource): DiffComponentState {
  if (source.error || target.error) return "Error";
  if (!source.files) return "MissingInSource";
  if (!target.files) return "MissingInTarget";
  const targetFiles = target.files;
  return source.files.length === targetFiles.length &&
    source.files.every(
      (file, index) =>
        file.path === targetFiles[index].path &&
        normalizeXmlForDiff(file.content) === normalizeXmlForDiff(targetFiles[index].content),
    )
    ? "Same"
    : "Changed";
}

function sourceErrorMessage(error: unknown) {
  return error instanceof Error
    ? redactSecrets(error.message)
    : "Unknown metadata retrieval error.";
}

function isLikelyMissingComponentError(message: string) {
  const normalized = message.toLowerCase();
  return (
    normalized.includes("not found") ||
    normalized.includes("does not exist") ||
    normalized.includes("cannot be found")
  );
}

const TYPE_LISTING_FAULT_CODES = new Set([
  "INVALID_FIELD",
  "INVALID_TYPE",
  "INSUFFICIENT_ACCESS",
  "UNKNOWN_EXCEPTION",
]);

/**
 * Returns a display message when listMetadata failed for reasons specific to
 * the requested type, or undefined for faults (auth, session, network) that
 * should fail the whole request.
 */
export function readTypeListingFault(error: unknown): string | undefined {
  if (!(error instanceof Error) || error instanceof ApiError) return undefined;
  const fault = error as Error & { errorCode?: unknown };
  const rawCode =
    typeof fault.errorCode === "string" && fault.errorCode ? fault.errorCode : fault.name;
  const code = rawCode.replace(/^sf:/, "");
  if (!TYPE_LISTING_FAULT_CODES.has(code)) return undefined;
  return redactSecrets(error.message) || code;
}
