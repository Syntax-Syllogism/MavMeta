// @vitest-environment node
import { Connection } from "@salesforce/core";
import { describe, expect, expectTypeOf, it } from "vitest";

import type {
  DeployConnection,
  DeployMetadataApi,
  FieldAccessConnection,
  LwcConnection,
  MetadataConnection,
  ObjectExplorerConnection,
  RetrieveConnection,
  SessionPort,
  SoqlConnection,
} from "./salesforce-ports";

describe("salesforce ports", () => {
  // Checked by `npm run typecheck`: a renamed or removed SDK method, or an
  // incompatible signature, stops these from compiling.
  it("are satisfied by the SDK Connection type without casts", () => {
    expectTypeOf<Connection>().toExtend<DeployConnection>();
    expectTypeOf<Connection>().toExtend<RetrieveConnection>();
    expectTypeOf<Connection>().toExtend<MetadataConnection>();
    expectTypeOf<Connection>().toExtend<LwcConnection>();
    expectTypeOf<Connection>().toExtend<ObjectExplorerConnection>();
    expectTypeOf<Connection>().toExtend<FieldAccessConnection>();
    expectTypeOf<Connection>().toExtend<SessionPort>();
    expectTypeOf<Connection>().toExtend<SoqlConnection>();
    expectTypeOf<Connection["metadata"]>().toExtend<DeployMetadataApi>();
    expectTypeOf<Connection["metadata"]["cancelDeploy"]>().toBeFunction();
  });

  it("ships deploy cancellation on the real SDK metadata API", () => {
    // @salesforce/core's Connection extends the jsforce one, which needs no auth to construct.
    const JsforceConnection = Object.getPrototypeOf(Connection) as new (config: {
      instanceUrl: string;
      accessToken: string;
    }) => Connection;
    const connection = new JsforceConnection({
      instanceUrl: "https://test.salesforce.com",
      accessToken: "not-a-real-token",
    });

    for (const method of ["deploy", "checkDeployStatus", "cancelDeploy", "retrieve"] as const) {
      expect(connection.metadata[method]).toBeTypeOf("function");
    }
  });
});
