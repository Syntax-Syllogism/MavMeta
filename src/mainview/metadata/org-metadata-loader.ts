import type { backendClient } from "../backend/backend-client";
import type {
  ListMetadataComponentsResponse,
  ListMetadataTypesResponse,
} from "../../shared/metadata";

type RequestKind = "types" | "components" | "source" | "saved-list" | "compare";
type MetadataClient = Pick<
  typeof backendClient,
  "listMetadataTypes" | "listMetadataComponents" | "getComponentSource"
>;

export class OrgMetadataLoader {
  private readonly pending = new Map<RequestKind, symbol>();
  private readonly types = new Map<string, ListMetadataTypesResponse>();
  private readonly components = new Map<string, Map<string, ListMetadataComponentsResponse>>();

  constructor(private readonly client: MetadataClient) {}

  begin(kind: RequestKind, username: string) {
    const id = Symbol();
    this.pending.set(kind, id);
    return { username, isCurrent: () => this.pending.get(kind) === id };
  }

  invalidate(...kinds: RequestKind[]) {
    for (const kind of kinds) this.pending.delete(kind);
  }

  reset() {
    this.pending.clear();
  }

  clearCache(username: string) {
    this.types.delete(username);
    this.components.delete(username);
  }

  cachedTypes(username: string) {
    return this.types.get(username);
  }

  cachedComponents(username: string, type: string) {
    return this.components.get(username)?.get(type.toLowerCase());
  }

  async loadTypes(request: ReturnType<OrgMetadataLoader["begin"]>, forceRefresh: boolean) {
    const response = await this.client.listMetadataTypes({
      target: { username: request.username },
      ...(forceRefresh ? { forceRefresh } : {}),
    });
    if (request.isCurrent()) this.types.set(request.username, response);
    return response;
  }

  async loadComponents(
    request: ReturnType<OrgMetadataLoader["begin"]>,
    metadataType: string,
    forceRefresh: boolean,
  ) {
    const response = await this.client.listMetadataComponents({
      target: { username: request.username },
      metadataType,
      ...(forceRefresh ? { forceRefresh } : {}),
    });
    if (request.isCurrent()) {
      const byType = this.components.get(request.username) ?? new Map();
      byType.set(metadataType.toLowerCase(), response);
      this.components.set(request.username, byType);
    }
    return response;
  }

  loadSource(username: string, metadataType: string, fullName: string) {
    return this.client.getComponentSource({ target: { username }, metadataType, fullName });
  }
}
