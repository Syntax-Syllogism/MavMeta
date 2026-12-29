import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  assertWriteAllowed,
  DEFAULT_AUTH_WRITE_GUARD_MODE,
  installAuthFileWriteGuard,
} from "./auth-file-write-guard";

describe("assertWriteAllowed", () => {
  it("throws in block mode for protected Salesforce auth paths", () => {
    const authPath = path.join(os.homedir(), ".sfdx", "some-user@example.com.json");
    expect(() => assertWriteAllowed(authPath, "w", "block")).toThrow(
      "Write access to Salesforce auth path is forbidden",
    );
  });

  it("warns and does not throw in warn mode for protected Salesforce auth paths", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const authPath = path.join(os.homedir(), ".sfdx", "some-user@example.com.json");
    expect(() => assertWriteAllowed(authPath, "w", "warn")).not.toThrow();
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});

describe("installAuthFileWriteGuard", () => {
  it("defaults to warn mode when called without options", () => {
    const fsOriginals = {
      open: fs.open,
      writeFile: fs.writeFile,
      appendFile: fs.appendFile,
    };
    const promisesOriginals = {
      open: fsPromises.open,
      writeFile: fsPromises.writeFile,
      appendFile: fsPromises.appendFile,
    };
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    // Stub the underlying write so nothing reaches the real home directory.
    const writeFileStub = vi.fn();
    fs.writeFile = writeFileStub as unknown as typeof fs.writeFile;
    try {
      installAuthFileWriteGuard();
      const authPath = path.join(os.homedir(), ".sf", "guard-default-test.json");
      const callback = () => {};

      expect(DEFAULT_AUTH_WRITE_GUARD_MODE).toBe("warn");
      expect(() => fs.writeFile(authPath, "{}", callback)).not.toThrow();
      expect(writeFileStub).toHaveBeenCalledWith(authPath, "{}", callback);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining(authPath));
    } finally {
      Object.assign(fs, fsOriginals);
      Object.assign(fsPromises, promisesOriginals);
      warnSpy.mockRestore();
    }
  });
});
