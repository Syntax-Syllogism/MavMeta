export type OrgEnvironment = "production" | "sandbox" | "dev-hub" | "scratch" | "unknown";

export type OrgAuthStatus = "connected" | "expired" | "unknown";

export type OrgSummary = {
  alias?: string;
  username: string;
  orgId?: string;
  instanceUrl?: string;
  loginUrl?: string;
  trialExpirationDate?: string;
  environment: OrgEnvironment;
  isDefault: boolean;
  authStatus: OrgAuthStatus;
};

/** Production and Dev Hub orgs need a typed confirmation before a write. */
export function isProductionLike(org: Pick<OrgSummary, "environment"> | undefined): boolean {
  return org?.environment === "production" || org?.environment === "dev-hub";
}

export type OrgTarget = {
  username: string;
  startPath?: string;
};

export type AuthOrgRequest = {
  loginUrl: string;
  alias?: string;
};

export type SetAliasRequest = {
  target: OrgTarget;
  alias: string;
};

export type OrgListResponse = {
  orgs: OrgSummary[];
  activeOrg?: OrgSummary;
};

export type OrgActionResponse = {
  org?: OrgSummary;
  message: string;
};
