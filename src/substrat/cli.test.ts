import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  spawnStreaming: vi.fn(),
  assertSubstratNodeVersion: vi.fn(),
  ensureSubstratPnpmWorkspace: vi.fn(),
  ensureSubstratApprovedRef: vi.fn(),
}));
vi.mock("@/ipc/utils/spawn_streaming", () => ({
  spawnStreaming: mocks.spawnStreaming,
}));
vi.mock("@/ipc/utils/socket_firewall", () => ({
  PNPM_INSTALL_POLICY_ARGS: ["--config.policy=x"],
  getPackageManagerCommandEnv: () => ({ PATH: "/managed" }),
}));
vi.mock("./runtime", () => ({
  assertSubstratNodeVersion: mocks.assertSubstratNodeVersion,
  ensureSubstratPnpmWorkspace: mocks.ensureSubstratPnpmWorkspace,
}));
vi.mock("./scaffold", () => ({
  ensureSubstratApprovedRef: mocks.ensureSubstratApprovedRef,
}));

import { DyadErrorKind } from "@/errors/dyad_error";
import {
  ensureSubstratDependencies,
  resolveSubstratCliScript,
  runSubstratCli,
  runSubstratDesignCheck,
} from "./cli";

let appPath: string;
let script: string;

beforeEach(async () => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  appPath = await mkdtemp(path.join(os.tmpdir(), "dyad-substrat-cli-"));
  script = path.join(
    appPath,
    "node_modules",
    "@substrat-run",
    "cli",
    "dist",
    "cli.js",
  );
});
afterEach(async () => {
  await rm(appPath, { recursive: true, force: true });
});

async function installCli() {
  const dir = path.join(appPath, "node_modules", "@substrat-run", "cli");
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({ bin: { substrat: "./dist/cli.js" } }),
  );
}

const result = (code: number, stdout = "", stderr = "") => ({
  code,
  stdout,
  stderr,
  aborted: false,
  timedOut: false,
});

const PLAN_JSON = JSON.stringify({
  digest: "e3ed4cc6e5d2",
  impact: { bump: "minor" },
  entry: "- 2026-12-11: …",
});

describe("resolveSubstratCliScript", () => {
  it("finds the project's own CLI script", async () => {
    await installCli();
    await expect(resolveSubstratCliScript(appPath)).resolves.toBe(script);
  });

  it("is null before the dependencies are installed", async () => {
    await expect(resolveSubstratCliScript(appPath)).resolves.toBeNull();
  });
});

describe("ensureSubstratDependencies", () => {
  it("installs with pnpm, past the project's packageManager pin", async () => {
    mocks.spawnStreaming.mockImplementationOnce(async () => {
      await installCli();
      return result(0);
    });
    await expect(ensureSubstratDependencies(appPath)).resolves.toBe(script);
    expect(mocks.ensureSubstratPnpmWorkspace).toHaveBeenCalledWith(appPath);
    expect(mocks.spawnStreaming).toHaveBeenCalledWith(
      expect.objectContaining({
        command: "pnpm",
        args: ["--config.policy=x", "install"],
        cwd: appPath,
        env: { PATH: "/managed", pnpm_config_pm_on_fail: "ignore" },
      }),
    );
  });

  it("doesn't install again once the CLI is there", async () => {
    await installCli();
    await ensureSubstratDependencies(appPath);
    expect(mocks.spawnStreaming).not.toHaveBeenCalled();
  });

  it("explains a failed install", async () => {
    mocks.spawnStreaming.mockResolvedValueOnce(
      result(1, "", "ERR_PNPM_FETCH_404"),
    );
    await expect(ensureSubstratDependencies(appPath)).rejects.toMatchObject({
      kind: DyadErrorKind.External,
      message: expect.stringContaining("ERR_PNPM_FETCH_404"),
    });
  });
});

describe("runSubstratCli", () => {
  it("runs the script with node and drops Node's SQLite warning", async () => {
    await installCli();
    mocks.spawnStreaming.mockResolvedValueOnce(
      result(
        0,
        "ok",
        "(node:1) ExperimentalWarning: SQLite is an experimental feature\nreal problem",
      ),
    );
    const run = await runSubstratCli({ appPath, args: ["surface"] });
    expect(mocks.assertSubstratNodeVersion).toHaveBeenCalled();
    expect(mocks.spawnStreaming).toHaveBeenCalledWith(
      expect.objectContaining({ command: "node", args: [script, "surface"] }),
    );
    expect(run.stderr).toBe("real problem");
  });

  it("reports a cancelled run as cancelled", async () => {
    await installCli();
    mocks.spawnStreaming.mockResolvedValueOnce({
      ...result(1),
      aborted: true,
    });
    await expect(
      runSubstratCli({ appPath, args: ["surface"] }),
    ).rejects.toMatchObject({ kind: DyadErrorKind.UserCancelled });
  });
});

describe("runSubstratDesignCheck", () => {
  beforeEach(installCli);

  const commands = () =>
    mocks.spawnStreaming.mock.calls.map(([options]) =>
      (options.args as string[]).slice(1).join(" "),
    );

  it("regenerates, then shows the delta against the approved design", async () => {
    mocks.spawnStreaming
      .mockResolvedValueOnce(result(0))
      .mockResolvedValueOnce(result(0))
      .mockResolvedValueOnce(result(0, PLAN_JSON))
      .mockResolvedValueOnce(result(0, "# Concept delta\n"));
    await expect(runSubstratDesignCheck({ appPath })).resolves.toEqual({
      ok: true,
      markdown: "# Concept delta",
      digest: "e3ed4cc6e5d2",
      bump: "minor",
      approvable: true,
    });
    expect(commands()).toEqual([
      "surface",
      "concept sync",
      "plan --base refs/substrat/approved --json",
      "plan --base refs/substrat/approved",
    ]);
    expect(mocks.ensureSubstratApprovedRef).toHaveBeenCalledWith(appPath);
  });

  it("has nothing to approve when plan proposes no entry", async () => {
    mocks.spawnStreaming
      .mockResolvedValueOnce(result(0))
      .mockResolvedValueOnce(result(0))
      .mockResolvedValueOnce(
        result(
          0,
          JSON.stringify({
            digest: "abc",
            impact: { bump: "none" },
            entry: null,
          }),
        ),
      )
      .mockResolvedValueOnce(result(0, "_Nothing to approve._"));
    await expect(runSubstratDesignCheck({ appPath })).resolves.toMatchObject({
      ok: true,
      approvable: false,
      bump: "none",
    });
  });

  it("goes on past a model with no entities yet", async () => {
    mocks.spawnStreaming
      .mockResolvedValueOnce(
        result(
          2,
          "",
          "Error: src/model.ts exports 0 emitted models, expected exactly 1",
        ),
      )
      .mockResolvedValueOnce(result(0))
      .mockResolvedValueOnce(
        result(0, JSON.stringify({ digest: "abc", entry: null })),
      )
      .mockResolvedValueOnce(result(0, "_Nothing to approve._"));
    await expect(runSubstratDesignCheck({ appPath })).resolves.toMatchObject({
      ok: true,
      approvable: false,
    });
    expect(commands()).toEqual([
      "surface",
      "concept sync",
      "plan --base refs/substrat/approved --json",
      "plan --base refs/substrat/approved",
    ]);
  });

  it("stops at the first failing step and returns its output", async () => {
    mocks.spawnStreaming.mockResolvedValueOnce(
      result(1, "", "src/entities.ts(3,1): error TS1005"),
    );
    await expect(runSubstratDesignCheck({ appPath })).resolves.toEqual({
      ok: false,
      step: "substrat surface",
      output: "src/entities.ts(3,1): error TS1005",
    });
    expect(commands()).toEqual(["surface"]);
  });

  describe("a module that won't load", () => {
    const CUT =
      "error: src/model.ts could not be imported — model: 2 problems in the operation declarations — fix them all before re-running:\n" +
      "  The surface is not stale, it is unreadable: re-emitting cannot fix that. Fix the module so it loads.";
    const FULL =
      "model: 2 problems in the operation declarations — fix them all before re-running:\n\n" +
      "1. model: 'todo/list-tasks' returns a bare array and does not declare `paged`\n" +
      "  Remedy: declare the ENTRY as `output` and add `paged`.";

    async function installPushModule() {
      const dist = path.join(
        appPath,
        "node_modules",
        "@substrat-run",
        "cli",
        "dist",
      );
      await mkdir(dist, { recursive: true });
      await writeFile(path.join(dist, "push.js"), "");
    }

    it("adds the full error the CLI cut to its first line", async () => {
      await installPushModule();
      mocks.spawnStreaming
        .mockResolvedValueOnce(result(1, "", CUT))
        .mockResolvedValueOnce(result(0, FULL));
      const check = await runSubstratDesignCheck({ appPath });
      expect(check).toMatchObject({ ok: false, step: "substrat surface" });
      expect(check.ok === false && check.output).toBe(
        `${CUT}\n\nThe full error (the CLI shows only its first line):\n\n${FULL}`,
      );
      const [, diagnose] = mocks.spawnStreaming.mock.calls;
      expect(diagnose[0]).toMatchObject({ command: "node", cwd: appPath });
      expect(diagnose[0].args.slice(0, 2)).toEqual([
        "--input-type=module",
        "-e",
      ]);
      expect(diagnose[0].args.slice(-1)).toEqual(["src/model.ts"]);
    });

    it("keeps the CLI's output when the module loads after all", async () => {
      await installPushModule();
      mocks.spawnStreaming
        .mockResolvedValueOnce(result(1, "", CUT))
        .mockResolvedValueOnce(result(0, ""));
      await expect(runSubstratDesignCheck({ appPath })).resolves.toEqual({
        ok: false,
        step: "substrat surface",
        output: CUT,
      });
    });

    it("doesn't try without the CLI's bundling helper", async () => {
      mocks.spawnStreaming.mockResolvedValueOnce(result(1, "", CUT));
      await expect(runSubstratDesignCheck({ appPath })).resolves.toEqual({
        ok: false,
        step: "substrat surface",
        output: CUT,
      });
      expect(mocks.spawnStreaming).toHaveBeenCalledTimes(1);
    });
  });

  it("reports unreadable plan JSON as a failure", async () => {
    mocks.spawnStreaming
      .mockResolvedValueOnce(result(0))
      .mockResolvedValueOnce(result(0))
      .mockResolvedValueOnce(result(0, "not json"));
    await expect(runSubstratDesignCheck({ appPath })).resolves.toMatchObject({
      ok: false,
      step: "substrat plan --base refs/substrat/approved --json",
    });
  });
});
