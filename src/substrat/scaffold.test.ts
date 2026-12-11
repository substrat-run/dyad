import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exec } from "dugite";

const mocks = vi.hoisted(() => ({ spawnStreaming: vi.fn() }));
vi.mock("@/ipc/utils/spawn_streaming", () => ({
  spawnStreaming: mocks.spawnStreaming,
}));
vi.mock("@/ipc/utils/socket_firewall", () => ({
  getPackageManagerCommandEnv: () => ({ PATH: "/managed" }),
}));

import { DyadErrorKind } from "@/errors/dyad_error";
import {
  DEFAULT_SUBSTRAT_CREATE_PACKAGE,
  buildSubstratScaffoldArgs,
  ensureSubstratApprovedRef,
  getSubstratCreatePackage,
  isSubstratProject,
  scaffoldSubstratApp,
} from "./scaffold";

let root: string;
let appPath: string;
beforeEach(async () => {
  mocks.spawnStreaming.mockReset();
  root = await mkdtemp(path.join(os.tmpdir(), "dyad-substrat-scaffold-"));
  appPath = path.join(root, "my-app");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const result = (code: number, extra: Record<string, unknown> = {}) => ({
  code,
  stdout: "",
  stderr: "",
  aborted: false,
  timedOut: false,
  ...extra,
});

describe("scaffold arguments", () => {
  it("runs create-substrat non-interactively into the app folder", () => {
    expect(buildSubstratScaffoldArgs("create-substrat@1.2.3")).toEqual([
      "exec",
      "--yes",
      "--package=create-substrat@1.2.3",
      "--",
      "create-substrat",
      ".",
    ]);
  });

  it("follows the latest release unless overridden", () => {
    expect(getSubstratCreatePackage({})).toBe(DEFAULT_SUBSTRAT_CREATE_PACKAGE);
    expect(
      getSubstratCreatePackage({
        DYAD_SUBSTRAT_CREATE_PACKAGE: " /tmp/create-substrat.tgz ",
      }),
    ).toBe("/tmp/create-substrat.tgz");
  });
});

describe("isSubstratProject", () => {
  it("recognises a package.json with a substrat block", async () => {
    await mkdir(appPath);
    expect(await isSubstratProject(appPath)).toBe(false);
    await writeFile(path.join(appPath, "package.json"), '{"name":"x"}');
    expect(await isSubstratProject(appPath)).toBe(false);
    await writeFile(
      path.join(appPath, "package.json"),
      '{"name":"x","substrat":{"slug":"x"}}',
    );
    expect(await isSubstratProject(appPath)).toBe(true);
  });
});

describe("scaffoldSubstratApp", () => {
  it("creates the folder and runs npm with Dyad's package-manager env", async () => {
    mocks.spawnStreaming.mockImplementation(async ({ cwd }) => {
      await writeFile(
        path.join(cwd, "package.json"),
        '{"name":"my-app","substrat":{"slug":"my-app"}}',
      );
      return result(0);
    });
    await scaffoldSubstratApp({ fullAppPath: appPath });
    expect(mocks.spawnStreaming).toHaveBeenCalledWith(
      expect.objectContaining({
        command: "npm",
        cwd: appPath,
        env: { PATH: "/managed" },
      }),
    );
  });

  it("refuses a folder that isn't empty", async () => {
    await mkdir(appPath);
    await writeFile(path.join(appPath, "README.md"), "hi");
    await expect(
      scaffoldSubstratApp({ fullAppPath: appPath }),
    ).rejects.toMatchObject({ kind: DyadErrorKind.Conflict });
    expect(mocks.spawnStreaming).not.toHaveBeenCalled();
  });

  it("reports a failed generator with the end of its output", async () => {
    mocks.spawnStreaming.mockResolvedValue(
      result(1, { stderr: "npm ERR! network request failed" }),
    );
    await expect(
      scaffoldSubstratApp({ fullAppPath: appPath }),
    ).rejects.toMatchObject({
      kind: DyadErrorKind.External,
      message: expect.stringContaining("npm ERR! network request failed"),
    });
  });

  it("treats a run that left no Substrat project as a failure", async () => {
    mocks.spawnStreaming.mockResolvedValue(result(0));
    await expect(
      scaffoldSubstratApp({ fullAppPath: appPath }),
    ).rejects.toMatchObject({ kind: DyadErrorKind.External });
  });

  it("reports cancellation as the user's", async () => {
    mocks.spawnStreaming.mockResolvedValue(result(1, { aborted: true }));
    await expect(
      scaffoldSubstratApp({ fullAppPath: appPath }),
    ).rejects.toMatchObject({ kind: DyadErrorKind.UserCancelled });
  });
});

describe("ensureSubstratApprovedRef", () => {
  const git = async (...args: string[]) => {
    const run = await exec(
      ["-c", "user.name=Test", "-c", "user.email=test@example.test", ...args],
      appPath,
    );
    expect(run.exitCode, run.stderr).toBe(0);
    return run.stdout.trim();
  };
  const approved = () => git("rev-parse", "refs/substrat/approved");

  beforeEach(async () => {
    await mkdir(appPath, { recursive: true });
    await git("init");
  });

  it("starts an app without one at its current commit", async () => {
    await git("commit", "--allow-empty", "-m", "scaffold");
    await ensureSubstratApprovedRef(appPath);
    expect(await approved()).toBe(await git("rev-parse", "HEAD"));
  });

  it("never moves an existing approval", async () => {
    await git("commit", "--allow-empty", "-m", "scaffold");
    await ensureSubstratApprovedRef(appPath);
    const first = await approved();
    await git("commit", "--allow-empty", "-m", "design change");
    await ensureSubstratApprovedRef(appPath);
    expect(await approved()).toBe(first);
  });

  it("refuses an app without commits", async () => {
    await expect(ensureSubstratApprovedRef(appPath)).rejects.toMatchObject({
      kind: DyadErrorKind.Precondition,
    });
  });
});
