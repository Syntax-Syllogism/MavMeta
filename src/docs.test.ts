import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { assertWriteAllowed, DEFAULT_AUTH_WRITE_GUARD_MODE } from "./server/auth-file-write-guard";

function readRepoFile(relativePath: string) {
  return readFileSync(path.resolve(process.cwd(), relativePath), "utf8");
}

/** The body of a level-two Markdown section, joined to one line so rewrapping is harmless. */
function section(markdown: string, heading: string) {
  const body = markdown.split(/^## /m).find((part) => part.startsWith(`${heading}\n`));
  expect(body, `missing section "${heading}"`).toBeDefined();
  return (body as string).replace(/\s+/g, " ");
}

/** Rows of the security doc's table of limits: a setting and the value it has. */
function statedLimits(markdown: string) {
  const body = markdown
    .split(/^##+ /m)
    .find((part) => part.startsWith("Limits of These Controls\n"));
  const rows = [...(body ?? "").matchAll(/^\| `([\w-]+)`\s*\| `(\w+)`\s*\|/gm)];
  return Object.fromEntries(rows.map((row) => [row[1], row[2]]));
}

function codeBlocks(markdown: string, language: string) {
  const pattern = new RegExp(`^\`\`\`${language}\\n([\\s\\S]*?)^\`\`\``, "gm");
  return [...markdown.matchAll(pattern)].map((match) => match[1]);
}

function publicMethods(source: string, className: string) {
  const file = ts.createSourceFile("source.ts", source, ts.ScriptTarget.Latest, true);
  const declaration = file.statements
    .filter(ts.isClassDeclaration)
    .find((statement) => statement.name?.text === className);
  return (declaration?.members ?? [])
    .filter(ts.isMethodDeclaration)
    .filter(
      (member) =>
        !(ts.getCombinedModifierFlags(member) & ts.ModifierFlags.NonPublicAccessibilityModifier),
    )
    .map((member) => member.name?.getText(file));
}

describe("repository documentation", () => {
  it("lists the CI triggers that ci.yml configures", () => {
    const workflow = parse(readRepoFile(".github/workflows/ci.yml")) as { on: unknown };
    const documented = codeBlocks(readRepoFile("docs/developer-guide.md"), "yaml")
      .map((block) => parse(block) as { on?: unknown })
      .filter((block) => block.on !== undefined);

    expect(documented).toHaveLength(1);
    expect(documented[0].on).toEqual(workflow.on);
  });

  it("matches the MetadataServiceApi and metadata view-model code", () => {
    const developerGuide = readRepoFile("docs/developer-guide.md");
    const metadataService = readRepoFile("src/server/metadata-service.ts");
    const metadataViewModel = readRepoFile("src/mainview/metadata/metadata-view-model.ts");

    for (const signature of [
      "export type MetadataServiceApi = {",
      "listMetadataTypes(request: ListMetadataTypesRequest): Promise<ListMetadataTypesResponse>;",
      "listMetadataComponents(",
      "invalidateComponentSource?(username: string): void;",
      "getCrossOrgComponentDiff(request: CrossOrgDiffRequest): Promise<CrossOrgDiffResponse>;",
    ]) {
      expect(metadataService).toContain(signature);
      expect(developerGuide).toContain(signature);
    }

    // Every view-model function the guide shows must exist.
    const documented = codeBlocks(developerGuide, "typescript")
      .filter((block) => block.includes("function matchesMetadataTypeFilter("))
      .flatMap((block) => [...block.matchAll(/export function (\w+)\(/g)].map((match) => match[1]));
    expect(documented).toContain("getMetadataComponentGroupName");
    for (const name of documented) {
      expect(metadataViewModel).toContain(`export function ${name}(`);
    }
  });

  it("only shows examples calling public OrgService methods", () => {
    const developerGuide = readRepoFile("docs/developer-guide.md");
    const available = publicMethods(readRepoFile("src/server/org-service.ts"), "OrgService");
    const called = [...developerGuide.matchAll(/\borgService\.(\w+)\(/g)].map((match) => match[1]);

    expect(called).not.toHaveLength(0);
    for (const name of called) expect(available).toContain(name);
  });

  it("ties the outbound-call claim to the host checks in the code", () => {
    const security = readRepoFile("docs/security.md");
    const claim = section(security, "What We Do Not Do");

    for (const [file, call] of [
      ["salesforce-request.ts", "assertSalesforceHost(connection.instanceUrl);"],
      ["salesforce-connection.ts", "assertSalesforceHost(connection.instanceUrl);"],
      ["org-service.ts", "assertSalesforceHost(loginUrl);"],
    ]) {
      expect(readRepoFile(`src/server/${file}`)).toContain(call);
    }
    expect(claim).toContain("`salesforce-request.ts`");
    expect(claim).toContain("`assertSalesforceHost`");
    // The limit of the claim: dependencies are not intercepted at runtime.
    expect(statedLimits(security)["outbound-interceptor-covers-dependencies"]).toBe("no");
  });

  it("describes what the auth-file write guard does and does not cover", () => {
    const security = readRepoFile("docs/security.md");
    const guard = readRepoFile("src/server/auth-file-write-guard.ts");
    const authPath = path.join(os.homedir(), ".sf", "docs-test.json");

    // Logging by default, so the mitigation must not read as prevention.
    expect(DEFAULT_AUTH_WRITE_GUARD_MODE).toBe("warn");
    expect(statedLimits(security)["auth-write-guard-default-mode"]).toBe(
      DEFAULT_AUTH_WRITE_GUARD_MODE,
    );
    const mitigationRow = security
      .split("\n")
      .find((line) => line.startsWith("| Auth-file corruption "));
    expect(mitigationRow).toContain(`\`${DEFAULT_AUTH_WRITE_GUARD_MODE}\` by default`);
    expect(mitigationRow).toContain("`block`");
    expect(mitigationRow).toContain("(#credential-model)");

    // The gaps the doc admits to are real.
    expect(() => assertWriteAllowed(authPath, "w", "block")).toThrow();
    expect(() => assertWriteAllowed(authPath, 1, "block")).not.toThrow();
    expect(guard).not.toMatch(/Sync\b|\brename\b/);

    const credentialModel = section(security, "Credential Model");
    expect(credentialModel).toContain("MAVMETA_AUTH_WRITE_GUARD_MODE=block");
    for (const gap of ["synchronous", "rename", "numeric"]) {
      expect(credentialModel).toContain(gap);
    }
  });
});
