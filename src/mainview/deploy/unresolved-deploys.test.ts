import { get } from "svelte/store";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../backend/backend-client", () => ({
  backendClient: {
    getDeployJobStatus: vi.fn(),
    cancelDeployJob: vi.fn(),
  },
}));

import { backendClient } from "../backend/backend-client";
import {
  cancelUnresolvedDeploy,
  checkUnresolvedDeploy,
  onDeployResolved,
  trackUnresolvedDeploy,
  unresolvedDeploys,
} from "./unresolved-deploys";

const mockedClient = vi.mocked(backendClient);
const jobId = "0Af000000000099AAA";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe("unresolved deploys", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    unresolvedDeploys.set([]);
    trackUnresolvedDeploy({
      jobId,
      orgUsername: "sandbox@example.com",
      label: "LWC save of helloWorld",
      message: "Deploy timed out.",
    });
  });

  it("keeps a terminal result when overlapping checks finish out of order", async () => {
    type Status = Awaited<ReturnType<typeof backendClient.getDeployJobStatus>>;
    const first = deferred<Status>();
    const second = deferred<Status>();
    mockedClient.getDeployJobStatus
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const resolved = vi.fn();
    const unsubscribe = onDeployResolved(resolved);

    const firstCheck = checkUnresolvedDeploy(jobId);
    const secondCheck = checkUnresolvedDeploy(jobId);
    second.resolve({
      jobId,
      state: "Succeeded",
      done: true,
      success: true,
      message: "Succeeded",
    });
    await secondCheck;

    first.resolve({
      jobId,
      state: "InProgress",
      done: false,
      success: false,
      message: "InProgress",
    });
    await firstCheck;

    expect(get(unresolvedDeploys)).toEqual([
      expect.objectContaining({ jobId, resolved: true, message: "Succeeded" }),
    ]);
    expect(resolved).toHaveBeenCalledTimes(1);

    await checkUnresolvedDeploy(jobId);
    expect(mockedClient.getDeployJobStatus).toHaveBeenCalledTimes(2);
    expect(resolved).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("does not let a late cancel result overwrite terminal feedback", async () => {
    type Cancel = Awaited<ReturnType<typeof backendClient.cancelDeployJob>>;
    const cancel = deferred<Cancel>();
    mockedClient.cancelDeployJob.mockReturnValueOnce(cancel.promise);
    mockedClient.getDeployJobStatus.mockResolvedValueOnce({
      jobId,
      state: "Succeeded",
      done: true,
      success: true,
      message: "Succeeded",
    });

    const cancelPromise = cancelUnresolvedDeploy(jobId);
    await checkUnresolvedDeploy(jobId);
    cancel.resolve({ jobId, canceled: false, message: "Cancel failed late." });

    await expect(cancelPromise).resolves.toBe("Cancel failed late.");
    expect(get(unresolvedDeploys)[0]).toMatchObject({
      resolved: true,
      message: "Succeeded",
    });
  });

  it("ignores late check errors once the job is terminal", async () => {
    type Status = Awaited<ReturnType<typeof backendClient.getDeployJobStatus>>;
    const first = deferred<Status>();
    const second = deferred<Status>();
    mockedClient.getDeployJobStatus
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const firstCheck = checkUnresolvedDeploy(jobId);
    const secondCheck = checkUnresolvedDeploy(jobId);
    second.resolve({
      jobId,
      state: "Failed",
      done: true,
      success: false,
      message: "Failed on org.",
    });
    await secondCheck;
    first.reject(new Error("Network failed late."));
    await firstCheck;

    expect(get(unresolvedDeploys)[0]).toMatchObject({
      resolved: true,
      message: "Failed on org.",
      checkFailed: false,
    });
  });
});
