import { Org } from "@salesforce/core";
import { describe, expect, it, vi } from "vitest";
import { createSalesforceConnection } from "./salesforce-connection";

vi.mock("@salesforce/core", () => ({ Org: { create: vi.fn() } }));

describe("createSalesforceConnection", () => {
  it("rejects a connection whose instance host is outside the allowlist", async () => {
    vi.mocked(Org.create).mockResolvedValue({
      getConnection: () => ({ instanceUrl: "https://example.org" }),
    } as unknown as Org);

    await expect(createSalesforceConnection("user@example.org")).rejects.toMatchObject({
      code: "INVALID_SALESFORCE_HOST",
    });
  });
});
