import { describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import JSZip from "jszip";

import { DeployService, resolveRetrieveComponentYieldMs } from "./deploy-service";
import { runMetadataDeploy } from "./metadata-deploy-runner";

describe("DeployService", () => {
  it("completes a destructive validation job and returns succeeded status", async () => {
    const sleep = vi.fn().mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const checkDeployStatus = vi
      .fn()
      .mockResolvedValueOnce({
        status: "InProgress",
        numberComponentsTotal: 2,
        numberComponentsDeployed: 1,
        numberComponentErrors: 0,
      })
      .mockResolvedValueOnce({
        status: "Succeeded",
        numberComponentsTotal: 2,
        numberComponentsDeployed: 2,
        numberComponentErrors: 0,
      });
    const connection = {
      getApiVersion: () => "58.0",
      query: vi.fn().mockResolvedValue({
        records: [{ IsSandbox: true, TrialExpirationDate: null }],
      }),
      metadata: {
        deploy: vi.fn().mockResolvedValue({ id: "0Afxx0000001" }),
        checkDeployStatus,
        cancelDeploy: vi.fn().mockResolvedValue(undefined),
      },
    };
    const service = new DeployService({
      connectionFactory: vi.fn().mockResolvedValue(connection),
      uuidFactory: () => "op-1",
      sleep,
      now: () => 1,
    });

    const started = await service.startDestructiveDeploy({
      target: { username: "user@example.com" },
      mode: "validate",
      components: [{ metadataType: "ApexClass", fullName: "MyClass" }],
    });
    expect(started).toEqual({ operationId: "op-1" });

    const status = await waitForTerminalStatus(service, "op-1");
    expect(status.status).toBe("succeeded");
    expect(status.percentComplete).toBe(100);
    expect(status.result?.environment).toBe("sandbox");
    expect(status.result?.success).toBe(true);
    expect(checkDeployStatus).toHaveBeenCalled();
    expect(sleep).toHaveBeenCalledWith(3000);
  });

  it("fails operation when Salesforce start payload has no deploy job id", async () => {
    const connection = {
      getApiVersion: () => "58.0",
      query: vi.fn().mockResolvedValue({ records: [] }),
      metadata: {
        deploy: vi.fn().mockResolvedValue({ warnings: [] }),
        checkDeployStatus: vi.fn(),
      },
    };
    const service = new DeployService({
      connectionFactory: vi.fn().mockResolvedValue(connection),
      uuidFactory: () => "op-2",
      sleep: async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      },
    });

    await service.startDestructiveDeploy({
      target: { username: "user@example.com" },
      mode: "deploy",
      components: [{ metadataType: "ApexClass", fullName: "MyClass" }],
    });

    const status = await waitForTerminalStatus(service, "op-2");
    expect(status.status).toBe("failed");
    expect(status.result?.message).toContain("Salesforce did not return a deploy job id.");
    expect(connection.metadata.checkDeployStatus).not.toHaveBeenCalled();
  });

  it("skips invalid metadata full names before deploy start", async () => {
    const connection = {
      getApiVersion: () => "58.0",
      query: vi.fn().mockResolvedValue({ records: [] }),
      metadata: {
        deploy: vi.fn(),
        checkDeployStatus: vi.fn(),
      },
    };
    const service = new DeployService({
      connectionFactory: vi.fn().mockResolvedValue(connection),
      uuidFactory: () => "op-invalid-name",
      sleep: async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      },
    });

    await service.startDestructiveDeploy({
      target: { username: "user@example.com" },
      mode: "deploy",
      components: [{ metadataType: "ApexClass", fullName: "Bad<Name" }],
    });

    const status = await waitForTerminalStatus(service, "op-invalid-name");
    expect(status.status).toBe("failed");
    expect(status.result?.skipped).toEqual([
      {
        metadataType: "ApexClass",
        fullName: "Bad<Name",
        reason: "Invalid metadata full name.",
      },
    ]);
    expect(connection.metadata.deploy).not.toHaveBeenCalled();
  });

  it("cancels a running operation and returns canceled state", async () => {
    const cancelDeploy = vi.fn().mockResolvedValue(undefined);
    const checkDeployStatus = vi
      .fn()
      .mockResolvedValueOnce({ status: "Canceling" })
      .mockResolvedValue({ status: "Canceled" });
    const connection = {
      getApiVersion: () => "58.0",
      query: vi.fn().mockResolvedValue({ records: [] }),
      metadata: {
        deploy: vi.fn().mockResolvedValue({ id: "0Afxx0000003" }),
        checkDeployStatus,
        cancelDeploy,
      },
    };
    const service = new DeployService({
      connectionFactory: vi.fn().mockResolvedValue(connection),
      uuidFactory: () => "op-3",
      sleep: async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      },
    });

    await service.startDestructiveDeploy({
      target: { username: "user@example.com" },
      mode: "deploy",
      components: [{ metadataType: "ApexClass", fullName: "DeleteMe" }],
    });
    const cancel = await service.cancelDestructiveDeploy("op-3");
    expect(cancel.message).toContain("queued");

    const status = await waitForTerminalStatus(service, "op-3");
    expect(cancelDeploy).toHaveBeenCalledExactlyOnceWith("0Afxx0000003");
    expect(checkDeployStatus).toHaveBeenCalledTimes(2);
    expect(status.status).toBe("canceled");
    expect(status.result?.state).toBe("Canceled");
  });

  it("reports cancellation failure for a known job and keeps tracking the deploy", async () => {
    const pending = Promise.withResolvers<{ status: string }>();
    const cancelDeploy = vi.fn().mockRejectedValue(new Error("Cancellation rejected"));
    const checkDeployStatus = vi.fn().mockReturnValue(pending.promise);
    const service = new DeployService({
      uuidFactory: () => "active-cancel",
      sleep: () => Promise.resolve(),
      connectionFactory: async () => ({
        getApiVersion: () => "58.0",
        query: async () => ({ records: [] }),
        metadata: {
          deploy: async () => ({ id: "job-id" }),
          checkDeployStatus,
          cancelDeploy,
          retrieve: vi.fn(),
        },
      }),
    });

    await service.startDestructiveDeploy({
      target: { username: "user@example.com" },
      mode: "deploy",
      components: [{ metadataType: "ApexClass", fullName: "DeleteMe" }],
    });
    await vi.waitFor(() => expect(checkDeployStatus).toHaveBeenCalledOnce());
    expect(await service.cancelDestructiveDeploy("active-cancel")).toMatchObject({
      canceled: false,
      message: expect.stringContaining("Cancellation rejected"),
    });
    expect((await service.getDestructiveDeployStatus("active-cancel")).status).toBe("running");

    pending.resolve({ status: "Succeeded" });
    expect((await waitForTerminalStatus(service, "active-cancel")).status).toBe("succeeded");
  });

  it("builds destructive manifests with the org's API version and reports the job id", async () => {
    const deploy = vi.fn().mockResolvedValue({ id: "0Afxx0000000004" });
    const service = new DeployService({
      connectionFactory: vi.fn().mockResolvedValue({
        getApiVersion: () => "58.0",
        query: vi.fn().mockResolvedValue({ records: [] }),
        metadata: {
          deploy,
          checkDeployStatus: vi.fn().mockResolvedValue({ status: "Succeeded" }),
          cancelDeploy: vi.fn(),
        },
      }),
      uuidFactory: () => "op-version",
      sleep: () => Promise.resolve(),
    });

    await service.startDestructiveDeploy({
      target: { username: "user@example.com" },
      mode: "validate",
      components: [{ metadataType: "ApexClass", fullName: "DeleteMe" }],
    });
    const status = await waitForTerminalStatus(service, "op-version");

    expect(status.jobId).toBe("0Afxx0000000004");
    const zip = await JSZip.loadAsync(deploy.mock.calls[0][0] as Buffer);
    const manifests = Object.values(zip.files).filter((file) => file.name.endsWith(".xml"));
    expect(manifests).toHaveLength(2);
    for (const manifest of manifests) {
      expect(await manifest.async("string")).toContain("<version>58.0</version>");
    }
  });

  it("writes layout and foldered names into the destructive manifest, XML-escaped", async () => {
    const deploy = vi.fn().mockResolvedValue({ id: "0Afxx0000000005" });
    const service = new DeployService({
      connectionFactory: vi.fn().mockResolvedValue({
        getApiVersion: () => "58.0",
        query: vi.fn().mockResolvedValue({ records: [] }),
        metadata: {
          deploy,
          checkDeployStatus: vi.fn().mockResolvedValue({ status: "Succeeded" }),
          cancelDeploy: vi.fn(),
        },
      }),
      uuidFactory: () => "op-member-names",
      sleep: () => Promise.resolve(),
    });

    await service.startDestructiveDeploy({
      target: { username: "user@example.com" },
      mode: "validate",
      components: [
        { metadataType: "Layout", fullName: "Account-Account Layout" },
        { metadataType: "Report", fullName: "Sales/ByMonth" },
        { metadataType: "Report", fullName: "Sales/R&D" },
      ],
    });
    const status = await waitForTerminalStatus(service, "op-member-names");

    expect(status.result?.skipped).toEqual([]);
    const zip = await JSZip.loadAsync(deploy.mock.calls[0][0] as Buffer);
    const manifest = await zip.file("destructiveChanges.xml")!.async("string");
    expect(manifest).toContain("<members>Account-Account Layout</members>");
    expect(manifest).toContain("<members>Sales/ByMonth</members>");
    expect(manifest).toContain("<members>Sales/R&amp;D</members>");
    expect(manifest).not.toContain("R&D");
  });

  it("checks names as sent, before trimming, when called without the route", async () => {
    const deploy = vi.fn();
    let nextOperation = 0;
    const service = new DeployService({
      connectionFactory: vi.fn().mockResolvedValue({
        getApiVersion: () => "58.0",
        query: vi.fn().mockResolvedValue({ records: [] }),
        metadata: { deploy },
      }),
      uuidFactory: () => `op-untrimmed-${++nextOperation}`,
    });
    const fullNames = ["MyClass\n", "\tMyClass", `${"a".repeat(512)} `];
    const components = fullNames.map((fullName) => ({ metadataType: "ApexClass", fullName }));
    const skipped = fullNames.map((fullName) => ({
      metadataType: "ApexClass",
      fullName: fullName.trim(),
      reason: "Invalid metadata full name.",
    }));

    const destructive = await service.startDestructiveDeploy({
      target: { username: "user@example.com" },
      mode: "validate",
      components,
    });
    const crossOrg = await service.startCrossOrgDeploy({
      source: { username: "source@example.com" },
      target: { username: "target@example.com" },
      mode: "validate",
      components,
    });

    const destructiveStatus = await service.getDestructiveDeployStatus(destructive.operationId);
    const crossOrgStatus = await service.getCrossOrgDeployStatus(crossOrg.operationId);
    expect(destructiveStatus.result?.skipped).toEqual(skipped);
    expect(crossOrgStatus.result?.skipped).toEqual(skipped);
    expect(deploy).not.toHaveBeenCalled();
  });

  it("keeps the folder path of a foldered report in the cross-org deploy zip", async () => {
    const sourceZip = new JSZip();
    sourceZip.file("unpackaged/package.xml", "<Package/>");
    sourceZip.file("unpackaged/reports/Sales/ByMonth.report", "<Report/>");
    const zipFile = (await sourceZip.generateAsync({ type: "nodebuffer" })).toString("base64");
    const deploy = vi.fn().mockResolvedValue({ id: "0Afxx0000000006" });
    const service = new DeployService({
      connectionFactory: vi.fn().mockResolvedValue({
        getApiVersion: () => "58.0",
        query: vi.fn().mockResolvedValue({ records: [] }),
        metadata: {
          deploy,
          checkDeployStatus: vi.fn().mockResolvedValue({ status: "Succeeded" }),
          retrieve: vi.fn().mockReturnValue({
            complete: vi.fn().mockResolvedValue({ zipFile }),
          }),
        },
      }),
      uuidFactory: () => "xop-foldered",
      sleep: () => Promise.resolve(),
    });

    await service.startCrossOrgDeploy({
      source: { username: "source@example.com" },
      target: { username: "target@example.com" },
      mode: "validate",
      components: [{ metadataType: "Report", fullName: "Sales/ByMonth" }],
    });
    const status = await waitForCrossOrgTerminalStatus(service, "xop-foldered");

    expect(status.result?.skipped).toEqual([]);
    const zip = await JSZip.loadAsync(deploy.mock.calls[0][0] as Buffer);
    expect(zip.file("reports/Sales/ByMonth.report")).not.toBeNull();
    expect(await zip.file("package.xml")!.async("string")).toContain(
      "<members>Sales/ByMonth</members>",
    );
  });

  it("caps finished operations, oldest first, without dropping running ones", async () => {
    const running = Promise.withResolvers<{ status: string }>();
    let nextOperation = 0;
    let nextJob = 0;
    let clock = 0;
    const service = new DeployService({
      connectionFactory: vi.fn().mockResolvedValue({
        getApiVersion: () => "58.0",
        query: vi.fn().mockResolvedValue({ records: [] }),
        metadata: {
          deploy: async () => ({ id: `job-${(nextJob += 1)}` }),
          checkDeployStatus: (jobId: string) =>
            jobId === "job-1" ? running.promise : Promise.resolve({ status: "Succeeded" }),
          cancelDeploy: vi.fn(),
        },
      }),
      uuidFactory: () => `op-${(nextOperation += 1)}`,
      sleep: () => Promise.resolve(),
      now: () => (clock += 1),
      maxSettledOperations: 1,
    });
    const request = {
      target: { username: "user@example.com" },
      mode: "deploy" as const,
      components: [{ metadataType: "ApexClass", fullName: "DeleteMe" }],
    };

    await service.startDestructiveDeploy(request);
    await service.startDestructiveDeploy(request);
    await waitForTerminalStatus(service, "op-2");
    await service.startDestructiveDeploy(request);
    await waitForTerminalStatus(service, "op-3");

    await expect(service.getDestructiveDeployStatus("op-2")).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(service.getDestructiveDeployStatus("op-1")).resolves.toMatchObject({
      status: "running",
    });
    // The longest-running operation finishes last, so it outlives ones started after it.
    running.resolve({ status: "Succeeded" });
    await waitForTerminalStatus(service, "op-1");
    await expect(service.getDestructiveDeployStatus("op-3")).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it("maps SucceededPartial into partial failure result state", async () => {
    const checkDeployStatus = vi.fn().mockResolvedValue({
      status: "SucceededPartial",
      numberComponentsTotal: 2,
      numberComponentsDeployed: 1,
      numberComponentErrors: 1,
      details: {
        componentFailures: {
          componentType: "ApexClass",
          fullName: "BrokenClass",
          problem: "Delete failed",
        },
      },
    });
    const connection = {
      getApiVersion: () => "58.0",
      query: vi.fn().mockResolvedValue({ records: [] }),
      metadata: {
        deploy: vi.fn().mockResolvedValue({ id: "0Afxx0000004" }),
        checkDeployStatus,
      },
    };
    const service = new DeployService({
      connectionFactory: vi.fn().mockResolvedValue(connection),
      uuidFactory: () => "op-4",
      sleep: async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      },
    });

    await service.startDestructiveDeploy({
      target: { username: "user@example.com" },
      mode: "deploy",
      components: [
        { metadataType: "ApexClass", fullName: "GoodClass" },
        { metadataType: "ApexClass", fullName: "BrokenClass" },
      ],
    });

    const status = await waitForTerminalStatus(service, "op-4");
    expect(status.status).toBe("failed");
    expect(status.result?.state).toBe("PartiallySucceeded");
    expect(status.result?.failed).toEqual([
      {
        metadataType: "ApexClass",
        fullName: "BrokenClass",
        problem: "Delete failed",
      },
    ]);
  });

  it("runs cross-org validate deploy and returns succeeded status", async () => {
    const sourceZip = new JSZip();
    sourceZip.file("classes/MyClass.cls", "public class MyClass {}");
    sourceZip.file(
      "classes/MyClass.cls-meta.xml",
      '<?xml version="1.0" encoding="UTF-8"?><ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>58.0</apiVersion><status>Active</status></ApexClass>',
    );
    const sourceZipBase64 = (
      await sourceZip.generateAsync({
        type: "nodebuffer",
        compression: "DEFLATE",
      })
    ).toString("base64");

    const checkDeployStatus = vi.fn().mockResolvedValue({
      status: "Succeeded",
      numberComponentsTotal: 1,
      numberComponentsDeployed: 1,
      numberComponentErrors: 0,
    });
    const connection = {
      query: vi.fn().mockResolvedValue({ records: [{ IsSandbox: true }] }),
      getApiVersion: vi.fn().mockReturnValue("58.0"),
      metadata: {
        deploy: vi.fn().mockResolvedValue({ id: "0Afxx0000005" }),
        checkDeployStatus,
        retrieve: vi.fn().mockReturnValue({
          complete: vi.fn().mockResolvedValue({
            zipFile: sourceZipBase64,
          }),
        }),
      },
    };
    const service = new DeployService({
      connectionFactory: vi.fn().mockResolvedValue(connection),
      uuidFactory: () => "xop-1",
      sleep: async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      },
    });

    await service.startCrossOrgDeploy({
      source: { username: "source@example.com" },
      target: { username: "target@example.com" },
      mode: "validate",
      components: [{ metadataType: "ApexClass", fullName: "MyClass" }],
    });
    const status = await waitForCrossOrgTerminalStatus(service, "xop-1");
    expect(status.status).toBe("succeeded");
    expect(status.result?.source.username).toBe("source@example.com");
    expect(status.result?.target.username).toBe("target@example.com");
  });

  it("rejects cross-org deploy when source and target are the same", async () => {
    const service = new DeployService({
      connectionFactory: vi.fn(),
    });
    await expect(
      service.startCrossOrgDeploy({
        source: { username: "same@example.com" },
        target: { username: "same@example.com" },
        mode: "validate",
        components: [{ metadataType: "ApexClass", fullName: "MyClass" }],
      }),
    ).rejects.toThrow("Source and target orgs must be different.");
  });

  it("builds cross-org deploy zip from retrieved source metadata files", async () => {
    const classZip = new JSZip();
    classZip.file("package.xml", "<Package/>");
    classZip.file("classes/MyClass.cls", "public class MyClass {}");
    classZip.file(
      "classes/MyClass.cls-meta.xml",
      '<?xml version="1.0" encoding="UTF-8"?><ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"></ApexClass>',
    );
    const objectZip = new JSZip();
    objectZip.file("package.xml", "<Package/>");
    objectZip.file(
      "objects/MyObject.object-meta.xml",
      '<?xml version="1.0" encoding="UTF-8"?><CustomObject xmlns="http://soap.sforce.com/2006/04/metadata"></CustomObject>',
    );

    const retrieveComplete = vi
      .fn()
      .mockResolvedValueOnce({
        zipFile: (
          await classZip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" })
        ).toString("base64"),
      })
      .mockResolvedValueOnce({
        zipFile: (
          await objectZip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" })
        ).toString("base64"),
      });
    const retrieve = vi.fn().mockReturnValue({ complete: retrieveComplete });
    const deploy = vi.fn().mockResolvedValue({ id: "0Afxx0000006" });
    const checkDeployStatus = vi.fn().mockResolvedValue({
      status: "Succeeded",
      numberComponentsTotal: 2,
      numberComponentsDeployed: 2,
      numberComponentErrors: 0,
    });
    const connection = {
      query: vi.fn().mockResolvedValue({ records: [{ IsSandbox: true }] }),
      getApiVersion: vi.fn().mockReturnValue("58.0"),
      metadata: {
        deploy,
        checkDeployStatus,
        retrieve,
        pollTimeout: undefined as number | undefined,
        pollInterval: undefined as number | undefined,
      },
    };
    const service = new DeployService({
      connectionFactory: vi.fn().mockResolvedValue(connection),
      uuidFactory: () => "xop-2",
      sleep: async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      },
    });

    await service.startCrossOrgDeploy({
      source: { username: "source@example.com" },
      target: { username: "target@example.com" },
      mode: "validate",
      components: [
        { metadataType: "ApexClass", fullName: "MyClass" },
        { metadataType: "CustomObject", fullName: "MyObject" },
      ],
    });
    await waitForCrossOrgTerminalStatus(service, "xop-2");

    expect(retrieve).toHaveBeenCalledTimes(2);
    expect(deploy).toHaveBeenCalledTimes(1);
    const deployZipArg = deploy.mock.calls[0]?.[0];
    expect(Buffer.isBuffer(deployZipArg)).toBe(true);
    const parsedZip = await JSZip.loadAsync(deployZipArg as Buffer);
    expect(parsedZip.file("classes/MyClass.cls")).toBeDefined();
    expect(parsedZip.file("classes/MyClass.cls-meta.xml")).toBeDefined();
    expect(parsedZip.file("objects/MyObject.object-meta.xml")).toBeDefined();
    const packageXml = await parsedZip.file("package.xml")?.async("string");
    expect(packageXml).toContain("<name>ApexClass</name>");
    expect(packageXml).toContain("<name>CustomObject</name>");
    expect(packageXml).toContain("<members>MyClass</members>");
    expect(packageXml).toContain("<members>MyObject</members>");
  });

  it("normalizes retrieved unpackaged paths before deploy", async () => {
    const sourceZip = new JSZip();
    sourceZip.file("unpackaged/package.xml", "<Package/>");
    sourceZip.file("unpackaged/classes/MyClass.cls", "public class MyClass {}");
    sourceZip.file(
      "unpackaged/classes/MyClass.cls-meta.xml",
      '<?xml version="1.0" encoding="UTF-8"?><ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"></ApexClass>',
    );
    const sourceZipBase64 = (
      await sourceZip.generateAsync({
        type: "nodebuffer",
        compression: "DEFLATE",
      })
    ).toString("base64");

    const retrieve = vi.fn().mockReturnValue({
      complete: vi.fn().mockResolvedValue({ zipFile: sourceZipBase64 }),
    });
    const deploy = vi.fn().mockResolvedValue({ id: "0Afxx0000010" });
    const checkDeployStatus = vi.fn().mockResolvedValue({
      status: "Succeeded",
      numberComponentsTotal: 1,
      numberComponentsDeployed: 1,
      numberComponentErrors: 0,
    });
    const connection = {
      query: vi.fn().mockResolvedValue({ records: [{ IsSandbox: true }] }),
      getApiVersion: vi.fn().mockReturnValue("58.0"),
      metadata: {
        deploy,
        checkDeployStatus,
        retrieve,
        pollTimeout: undefined as number | undefined,
        pollInterval: undefined as number | undefined,
      },
    };
    const service = new DeployService({
      connectionFactory: vi.fn().mockResolvedValue(connection),
      uuidFactory: () => "xop-5",
      sleep: async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      },
    });

    await service.startCrossOrgDeploy({
      source: { username: "source@example.com" },
      target: { username: "target@example.com" },
      mode: "validate",
      components: [{ metadataType: "ApexClass", fullName: "MyClass" }],
    });
    await waitForCrossOrgTerminalStatus(service, "xop-5");

    expect(connection.metadata.pollTimeout).toBe(120000);
    expect(connection.metadata.pollInterval).toBe(2000);

    const deployZipArg = deploy.mock.calls[0]?.[0];
    const parsedZip = await JSZip.loadAsync(deployZipArg as Buffer);
    expect(parsedZip.file("classes/MyClass.cls")).toBeDefined();
    expect(parsedZip.file("classes/MyClass.cls-meta.xml")).toBeDefined();
    expect(parsedZip.file("unpackaged/classes/MyClass.cls")).toBeNull();
  });

  it("fails cross-org deploy when retrieved zip contains path traversal entries", async () => {
    const loadAsyncSpy = vi.spyOn(JSZip, "loadAsync").mockResolvedValueOnce({
      files: {
        "../escape.cls": {
          dir: false,
          async: vi.fn().mockResolvedValue("public class Escape {}"),
        },
      },
    } as any);

    const retrieve = vi.fn().mockReturnValue({
      complete: vi.fn().mockResolvedValue({ zipFile: Buffer.from("zip").toString("base64") }),
    });
    const deploy = vi.fn();
    const connection = {
      query: vi.fn().mockResolvedValue({ records: [{ IsSandbox: true }] }),
      getApiVersion: vi.fn().mockReturnValue("58.0"),
      metadata: {
        deploy,
        checkDeployStatus: vi.fn(),
        retrieve,
        pollTimeout: undefined as number | undefined,
        pollInterval: undefined as number | undefined,
      },
    };
    const service = new DeployService({
      connectionFactory: vi.fn().mockResolvedValue(connection),
      uuidFactory: () => "xop-path-traversal",
      sleep: async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      },
    });

    await service.startCrossOrgDeploy({
      source: { username: "source@example.com" },
      target: { username: "target@example.com" },
      mode: "validate",
      components: [{ metadataType: "ApexClass", fullName: "MyClass" }],
    });

    const status = await waitForCrossOrgTerminalStatus(service, "xop-path-traversal");
    expect(status.status).toBe("failed");
    expect(deploy).not.toHaveBeenCalled();
    loadAsyncSpy.mockRestore();
  });

  it("keeps richer custom object metadata when field retrieve returns partial object xml", async () => {
    const objectZip = new JSZip();
    objectZip.file("package.xml", "<Package/>");
    objectZip.file(
      "objects/CKR_SupportedObject__mdt.object",
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<CustomObject xmlns="http://soap.sforce.com/2006/04/metadata">',
        "  <label>Supported Object</label>",
        "  <pluralLabel>Supported Objects</pluralLabel>",
        "</CustomObject>",
      ].join("\n"),
    );
    const fieldZip = new JSZip();
    fieldZip.file("package.xml", "<Package/>");
    fieldZip.file(
      "objects/CKR_SupportedObject__mdt.object",
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<CustomObject xmlns="http://soap.sforce.com/2006/04/metadata">',
        "  <fields>",
        "    <fullName>CKR_ObjectApiName__c</fullName>",
        "    <label>Object API Name</label>",
        "    <type>Text</type>",
        "  </fields>",
        "</CustomObject>",
      ].join("\n"),
    );

    const retrieveComplete = vi
      .fn()
      .mockResolvedValueOnce({
        zipFile: (
          await objectZip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" })
        ).toString("base64"),
      })
      .mockResolvedValueOnce({
        zipFile: (
          await fieldZip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" })
        ).toString("base64"),
      });
    const retrieve = vi.fn().mockReturnValue({ complete: retrieveComplete });
    const deploy = vi.fn().mockResolvedValue({ id: "0Afxx0000011" });
    const checkDeployStatus = vi.fn().mockResolvedValue({
      status: "Succeeded",
      numberComponentsTotal: 2,
      numberComponentsDeployed: 2,
      numberComponentErrors: 0,
    });
    const connection = {
      query: vi.fn().mockResolvedValue({ records: [{ IsSandbox: true }] }),
      getApiVersion: vi.fn().mockReturnValue("58.0"),
      metadata: {
        deploy,
        checkDeployStatus,
        retrieve,
      },
    };
    const service = new DeployService({
      connectionFactory: vi.fn().mockResolvedValue(connection),
      uuidFactory: () => "xop-object-merge",
      sleep: async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      },
    });

    await service.startCrossOrgDeploy({
      source: { username: "source@example.com" },
      target: { username: "target@example.com" },
      mode: "validate",
      components: [
        { metadataType: "CustomObject", fullName: "CKR_SupportedObject__mdt" },
        {
          metadataType: "CustomField",
          fullName: "CKR_SupportedObject__mdt.CKR_ObjectApiName__c",
        },
      ],
    });
    await waitForCrossOrgTerminalStatus(service, "xop-object-merge");

    const deployZipArg = deploy.mock.calls[0]?.[0];
    const parsedZip = await JSZip.loadAsync(deployZipArg as Buffer);
    const objectXml = await parsedZip
      .file("objects/CKR_SupportedObject__mdt.object")
      ?.async("string");
    expect(objectXml).toContain("<label>Supported Object</label>");
    expect(objectXml).toContain("<pluralLabel>Supported Objects</pluralLabel>");
  });

  it("returns failed cross-org status when source retrieve has no zip content", async () => {
    const retrieve = vi.fn().mockReturnValue({
      complete: vi.fn().mockResolvedValue({ zipFile: undefined }),
    });
    const connection = {
      query: vi.fn().mockResolvedValue({ records: [{ IsSandbox: true }] }),
      getApiVersion: vi.fn().mockReturnValue("58.0"),
      metadata: {
        deploy: vi.fn().mockResolvedValue({ id: "0Afxx0000007" }),
        checkDeployStatus: vi.fn(),
        retrieve,
      },
    };
    const service = new DeployService({
      connectionFactory: vi.fn().mockResolvedValue(connection),
      uuidFactory: () => "xop-3",
      sleep: async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      },
    });

    await service.startCrossOrgDeploy({
      source: { username: "source@example.com" },
      target: { username: "target@example.com" },
      mode: "deploy",
      components: [{ metadataType: "ApexClass", fullName: "MyClass" }],
    });

    const status = await waitForCrossOrgTerminalStatus(service, "xop-3");
    expect(status.status).toBe("failed");
    expect(status.result?.message).toContain(
      "Could not retrieve ApexClass:MyClass from source org",
    );
  });

  it("fails cross-org deploy gracefully when retrieve polling times out", async () => {
    const locator = new EventEmitter() as EventEmitter & {
      complete: () => Promise<{ zipFile?: string }>;
    };
    locator.complete = vi.fn().mockImplementation(async () => {
      const timeoutError = new Error("Polling time out. Retrieve operation is not completed.");
      locator.emit("error", timeoutError);
      throw timeoutError;
    });
    const retrieve = vi.fn().mockReturnValue(locator);
    const connection = {
      query: vi.fn().mockResolvedValue({ records: [{ IsSandbox: true }] }),
      getApiVersion: vi.fn().mockReturnValue("58.0"),
      metadata: {
        deploy: vi.fn().mockResolvedValue({ id: "0Afxx0011111" }),
        checkDeployStatus: vi.fn(),
        retrieve,
      },
    };
    const service = new DeployService({
      connectionFactory: vi.fn().mockResolvedValue(connection),
      uuidFactory: () => "xop-timeout",
      sleep: async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      },
    });

    await service.startCrossOrgDeploy({
      source: { username: "source@example.com" },
      target: { username: "target@example.com" },
      mode: "validate",
      components: [{ metadataType: "CustomMetadata", fullName: "Some_Type__mdt" }],
    });

    const status = await waitForCrossOrgTerminalStatus(service, "xop-timeout");
    expect(status.status).toBe("failed");
    expect(status.result?.message).toContain("Source retrieve failed for");
    expect(status.result?.message).toContain("Polling time out");
  });

  it("surfaces Salesforce cancellation failure and reports the real cross-org outcome", async () => {
    const sourceZip = new JSZip();
    sourceZip.file("classes/MyClass.cls", "public class MyClass {}");
    sourceZip.file(
      "classes/MyClass.cls-meta.xml",
      '<?xml version="1.0" encoding="UTF-8"?><ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"></ApexClass>',
    );
    const sourceZipBase64 = (
      await sourceZip.generateAsync({
        type: "nodebuffer",
        compression: "DEFLATE",
      })
    ).toString("base64");

    const checkDeployStatus = vi
      .fn()
      .mockResolvedValueOnce({ status: "InProgress" })
      .mockResolvedValue({ status: "Succeeded" });
    const cancelDeploy = vi.fn().mockRejectedValue(new Error("Cancel unavailable"));
    const connection = {
      query: vi.fn().mockResolvedValue({ records: [{ IsSandbox: true }] }),
      getApiVersion: vi.fn().mockReturnValue("58.0"),
      metadata: {
        deploy: vi.fn().mockResolvedValue({ id: "0Afxx0000008" }),
        checkDeployStatus,
        cancelDeploy,
        retrieve: vi.fn().mockReturnValue({
          complete: vi.fn().mockResolvedValue({ zipFile: sourceZipBase64 }),
        }),
      },
    };
    const service = new DeployService({
      connectionFactory: vi.fn().mockResolvedValue(connection),
      uuidFactory: () => "xop-4",
      sleep: async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      },
    });

    await service.startCrossOrgDeploy({
      source: { username: "source@example.com" },
      target: { username: "target@example.com" },
      mode: "deploy",
      components: [{ metadataType: "ApexClass", fullName: "MyClass" }],
    });
    await service.cancelCrossOrgDeploy("xop-4");
    const status = await waitForCrossOrgTerminalStatus(service, "xop-4");
    expect(status.status).toBe("succeeded");
    expect(status.result?.state).toBe("Succeeded");
    expect(status.message).toContain("Cancel unavailable");
    expect(cancelDeploy).toHaveBeenCalledExactlyOnceWith("0Afxx0000008");
  });

  it("reads a job it never started and reports the org settled only once it finishes", async () => {
    const connection = {
      metadata: {
        checkDeployStatus: vi
          .fn()
          .mockResolvedValueOnce({ status: "InProgress" })
          .mockResolvedValueOnce({ status: "Succeeded", done: true }),
        cancelDeploy: vi.fn().mockRejectedValue(new Error("Already completed")),
      },
    };
    const onDeploySettled = vi.fn();
    const service = new DeployService({
      connectionFactory: vi.fn().mockResolvedValue(connection),
      onDeploySettled,
    });
    const request = { orgUsername: "user@example.com", jobId: "0Af000000000099AAA" };

    await expect(service.getDeployJobStatus(request)).resolves.toMatchObject({ done: false });
    expect(onDeploySettled).not.toHaveBeenCalled();
    await expect(service.getDeployJobStatus(request)).resolves.toMatchObject({
      done: true,
      success: true,
    });
    expect(onDeploySettled).toHaveBeenCalledWith("user@example.com");
    await expect(service.cancelDeployJob(request)).resolves.toMatchObject({ canceled: false });
  });

  describe("status tracking after a job has started", () => {
    const yieldingSleep = () =>
      vi.fn().mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

    function unknownStateConnection(checkDeployStatus = vi.fn<() => Promise<unknown>>()) {
      return {
        getApiVersion: () => "58.0",
        query: vi.fn().mockResolvedValue({ records: [{ IsSandbox: true }] }),
        metadata: {
          deploy: vi.fn().mockResolvedValue({ id: "0Afxx0000000001" }),
          checkDeployStatus,
          cancelDeploy: vi.fn().mockResolvedValue({ done: true, id: "0Afxx0000000001" }),
        },
      };
    }

    const request = {
      target: { username: "user@example.com" },
      mode: "deploy" as const,
      components: [{ metadataType: "ApexClass", fullName: "MyClass" }],
    };

    it("retries transient status errors with backoff and reports the real outcome", async () => {
      const sleep = yieldingSleep();
      const connection = unknownStateConnection(
        vi
          .fn()
          .mockRejectedValueOnce(new Error("socket hang up"))
          .mockRejectedValueOnce(new Error("socket hang up"))
          .mockResolvedValue({ status: "Succeeded" }),
      );
      const service = new DeployService({
        connectionFactory: vi.fn().mockResolvedValue(connection),
        uuidFactory: () => "op-retry",
        sleep,
      });

      await service.startDestructiveDeploy(request);
      const status = await waitForTerminalStatus(service, "op-retry");

      expect(status.status).toBe("succeeded");
      expect(sleep.mock.calls.map(([delay]) => delay)).toEqual([3000, 3000, 6000]);
    });

    it("reports unknown with the job id after repeated errors and can still cancel", async () => {
      const connection = unknownStateConnection(
        vi.fn().mockRejectedValue(new Error("socket hang up")),
      );
      const onDeploySettled = vi.fn();
      let currentTime = 1;
      const service = new DeployService({
        connectionFactory: vi.fn().mockResolvedValue(connection),
        uuidFactory: () => "op-unknown",
        sleep: yieldingSleep(),
        now: () => currentTime,
        onDeploySettled,
      });

      await service.startDestructiveDeploy(request);
      await vi.waitFor(() => expect(onDeploySettled).toHaveBeenCalledWith("user@example.com"));

      expect(connection.metadata.checkDeployStatus).toHaveBeenCalledTimes(4);
      // Unknown operations are not pruned, so status and cancel stay available.
      currentTime += 60 * 60 * 1000;
      const status = await service.getDestructiveDeployStatus("op-unknown");
      expect(status.status).toBe("unknown");
      expect(status.message).toContain("0Afxx0000000001");
      expect(status.message).toContain("socket hang up");
      expect(status.result).toMatchObject({
        success: false,
        state: "Unknown",
        rawResult: { id: "0Afxx0000000001" },
      });

      await expect(service.cancelDestructiveDeploy("op-unknown")).resolves.toMatchObject({
        canceled: true,
      });
      expect(connection.metadata.cancelDeploy).toHaveBeenCalledWith("0Afxx0000000001");
      expect((await service.getDestructiveDeployStatus("op-unknown")).status).toBe("unknown");
    });

    it("lets a failed cancellation be retried while the outcome is unknown", async () => {
      const connection = unknownStateConnection(vi.fn().mockRejectedValue(new Error("offline")));
      connection.metadata.cancelDeploy.mockRejectedValueOnce(new Error("offline"));
      const onDeploySettled = vi.fn();
      const service = new DeployService({
        connectionFactory: vi.fn().mockResolvedValue(connection),
        uuidFactory: () => "op-cancel-retry",
        sleep: yieldingSleep(),
        onDeploySettled,
      });

      await service.startDestructiveDeploy(request);
      await vi.waitFor(() => expect(onDeploySettled).toHaveBeenCalled());

      await expect(service.cancelDestructiveDeploy("op-cancel-retry")).resolves.toMatchObject({
        canceled: false,
      });
      await expect(service.cancelDestructiveDeploy("op-cancel-retry")).resolves.toMatchObject({
        canceled: true,
      });
      expect(connection.metadata.cancelDeploy).toHaveBeenCalledTimes(2);
    });

    it("reports unknown when the overall timeout expires after the job starts", async () => {
      const connection = unknownStateConnection();
      const result = await runMetadataDeploy({
        metadata: connection.metadata,
        zipBuffer: Buffer.from("zip"),
        sleep: () => new Promise<void>(() => {}),
        pollIntervalMs: 1,
        timeoutMs: 10,
      });

      expect(result.state).toBe("Unknown");
      expect(result.message).toContain("timed out after 10ms");
      expect(result.message).toContain("0Afxx0000000001");
    });

    it("still fails when deploy() itself rejects", async () => {
      const connection = unknownStateConnection();
      connection.metadata.deploy.mockRejectedValue(new Error("INVALID_SESSION_ID"));
      const service = new DeployService({
        connectionFactory: vi.fn().mockResolvedValue(connection),
        uuidFactory: () => "op-start-fail",
        sleep: yieldingSleep(),
      });

      await service.startDestructiveDeploy(request);
      const status = await waitForTerminalStatus(service, "op-start-fail");

      expect(status.status).toBe("failed");
      expect(connection.metadata.checkDeployStatus).not.toHaveBeenCalled();
    });
  });
});

async function waitForTerminalStatus(
  service: DeployService,
  operationId: string,
  maxAttempts = 120,
) {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const status = await service.getDestructiveDeployStatus(operationId);
    if (
      status.status === "succeeded" ||
      status.status === "failed" ||
      status.status === "canceled"
    ) {
      return status;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  throw new Error(`Operation ${operationId} did not reach terminal state in time.`);
}

async function waitForCrossOrgTerminalStatus(
  service: DeployService,
  operationId: string,
  maxAttempts = 120,
) {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const status = await service.getCrossOrgDeployStatus(operationId);
    if (
      status.status === "succeeded" ||
      status.status === "failed" ||
      status.status === "canceled"
    ) {
      return status;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  throw new Error(`Cross-org operation ${operationId} did not reach terminal state in time.`);
}

describe("resolveRetrieveComponentYieldMs", () => {
  // NODE_ENV=test turns the default pause off, so stub a runtime environment.
  function resolveWith(value: string | undefined) {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("MAVMETA_RETRIEVE_COMPONENT_YIELD_MS", value);
    try {
      return resolveRetrieveComponentYieldMs();
    } finally {
      vi.unstubAllEnvs();
    }
  }

  it.each([undefined, "", "   ", "\t\n"])("uses the default for %j", (value) => {
    expect(resolveWith(value)).toBe(500);
  });

  it("keeps 0 as an explicit off switch", () => {
    expect(resolveWith("0")).toBe(0);
  });

  it("uses a configured value", () => {
    expect(resolveWith(" 25 ")).toBe(25);
  });

  it.each(["-1", "abc", "Infinity"])("uses the default for invalid value %j", (value) => {
    expect(resolveWith(value)).toBe(500);
  });
});

describe("DeployService cancel of an unknown operation", () => {
  it("marks the miss, so a caller can cancel by job ID instead", async () => {
    const service = new DeployService({ connectionFactory: vi.fn() });

    for (const cancel of [
      service.cancelDestructiveDeploy("gone"),
      service.cancelCrossOrgDeploy("gone"),
    ]) {
      await expect(cancel).resolves.toMatchObject({ canceled: false, operationNotFound: true });
    }
  });
});
