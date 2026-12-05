import { Org } from "@salesforce/core";
import { assertSalesforceHost } from "./salesforce-host";

export function getSalesforceConnection(org: Org) {
  return validateSalesforceConnection(org.getConnection());
}

export function validateSalesforceConnection<T extends { instanceUrl: string }>(connection: T): T {
  assertSalesforceHost(connection.instanceUrl);
  return connection;
}

export async function createSalesforceConnection(username: string) {
  return getSalesforceConnection(await Org.create({ aliasOrUsername: username }));
}
