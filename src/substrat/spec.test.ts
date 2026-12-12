import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { exec } from "dugite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  runSubstratCli: vi.fn(),
  runSubstratDesignCheck: vi.fn(),
}));
vi.mock("./cli", () => mocks);
const generate = vi.hoisted(() => ({ generateFromApprovedDesign: vi.fn() }));
vi.mock("./generate", () => generate);
// Commits carry Dyad's identity, which would otherwise ask GitHub for it.
vi.mock("@/ipc/utils/git_author", () => ({
  getGitAuthor: async () => ({ name: "Dyad", email: "git@dyad.test" }),
}));

import { DyadErrorKind } from "@/errors/dyad_error";
import {
  approveSubstratDesign,
  readOpenApiOperations,
  readSubstratSpec,
  withoutApproveCommand,
} from "./spec";

let appPath: string;

const git = async (...args: string[]) => {
  const run = await exec(
    ["-c", "user.name=Test", "-c", "user.email=test@example.test", ...args],
    appPath,
  );
  expect(run.exitCode, run.stderr).toBe(0);
  return run.stdout.trim();
};
const approvedRef = () => git("rev-parse", "refs/substrat/approved");

const cli = (code: number, stdout = "", stderr = "") => ({
  code,
  stdout,
  stderr,
  aborted: false,
  timedOut: false,
});

const DELTA = {
  ok: true as const,
  markdown:
    "# Concept delta\nEntities: added `loaner`.\nApprove: `substrat plan --approve e3ed --by x --why y`.",
  digest: "e3ed",
  bump: "minor",
  approvable: true,
};

beforeEach(async () => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  generate.generateFromApprovedDesign.mockReset();
  generate.generateFromApprovedDesign.mockResolvedValue({
    generated: [],
    problems: [],
  });
  appPath = await mkdtemp(path.join(os.tmpdir(), "dyad-substrat-spec-"));
  await git("init");
  await mkdir(path.join(appPath, "spec"));
  await writeFile(path.join(appPath, "spec", "concept.md"), "# Loan desk\n");
  await git("add", ".");
  await git("commit", "-m", "scaffold");
  await git("update-ref", "refs/substrat/approved", "HEAD");
});
afterEach(async () => {
  await rm(appPath, { recursive: true, force: true });
});

describe("withoutApproveCommand", () => {
  it("drops the line that would approve the delta", () => {
    expect(withoutApproveCommand(DELTA.markdown)).toBe(
      "# Concept delta\nEntities: added `loaner`.",
    );
  });
});

describe("readOpenApiOperations", () => {
  it("lists each method of each path", () => {
    expect(
      readOpenApiOperations({
        paths: {
          "/loans": {
            get: { summary: "List loans" },
            post: {},
            parameters: [],
          },
        },
      }),
    ).toEqual([
      { method: "GET", path: "/loans", summary: "List loans" },
      { method: "POST", path: "/loans", summary: null },
    ]);
  });

  it("is empty for anything else", () => {
    expect(readOpenApiOperations(null)).toEqual([]);
    expect(readOpenApiOperations({ paths: "no" })).toEqual([]);
  });
});

describe("readSubstratSpec", () => {
  it("reads the documents, the model page and the delta", async () => {
    await writeFile(path.join(appPath, "PERMISSIONS.md"), "# Permissions\n");
    await writeFile(
      path.join(appPath, "openapi.json"),
      JSON.stringify({ paths: { "/x": { get: {} } } }),
    );
    mocks.runSubstratDesignCheck.mockResolvedValue(DELTA);
    mocks.runSubstratCli.mockImplementation(async ({ args }) => {
      await writeFile(args[3], "<html>model</html>");
      return cli(0);
    });

    const spec = await readSubstratSpec({ appPath, phase: "design" });
    expect(spec).toMatchObject({
      phase: "design",
      concept: "# Loan desk\n",
      permissions: "# Permissions\n",
      modelHtml: "<html>model</html>",
      api: [{ method: "GET", path: "/x", summary: null }],
      plan: { ok: true, digest: "e3ed", approvable: true },
    });
    expect(spec.plan.ok && spec.plan.markdown).not.toContain("--approve");
    expect(mocks.runSubstratCli.mock.calls[0][0].args.slice(0, 3)).toEqual([
      "model",
      "view",
      "--out",
    ]);
  });

  it("returns a failing check without rendering the model", async () => {
    mocks.runSubstratDesignCheck.mockResolvedValue({
      ok: false,
      step: "substrat surface",
      output: "TS1005",
    });
    const spec = await readSubstratSpec({ appPath, phase: "design" });
    expect(spec.plan).toEqual({
      ok: false,
      step: "substrat surface",
      output: "TS1005",
    });
    expect(spec.modelHtml).toBeNull();
    expect(spec.api).toBeNull();
    expect(mocks.runSubstratCli).not.toHaveBeenCalled();
  });
});

describe("approveSubstratDesign", () => {
  const input = () => ({ appPath, digest: "e3ed", by: "Greta", why: "Fits" });
  /** What `plan --approve` does: append the decisions-log entry. */
  const approveWritesLogEntry = async () => {
    await writeFile(
      path.join(appPath, "spec", "concept.md"),
      "# Loan desk\n- Approved by Greta\n",
    );
    return cli(0);
  };

  it("records the approval, commits it and moves the approved ref", async () => {
    await writeFile(
      path.join(appPath, "spec", "concept.md"),
      "# Loan desk\nLoaners.\n",
    );
    mocks.runSubstratDesignCheck.mockResolvedValue(DELTA);
    mocks.runSubstratCli.mockImplementation(async () => {
      // What `plan --approve` does: the decisions-log entry.
      await writeFile(
        path.join(appPath, "spec", "concept.md"),
        "# Loan desk\nLoaners.\n- Approved by Greta\n",
      );
      return cli(0);
    });

    const { commitHash } = await approveSubstratDesign(input());

    expect(mocks.runSubstratCli).toHaveBeenCalledWith(
      expect.objectContaining({
        args: [
          "plan",
          "--base",
          "refs/substrat/approved",
          "--approve",
          "e3ed",
          "--by",
          "Greta",
          "--why",
          "Fits",
        ],
      }),
    );
    expect(await git("rev-parse", "HEAD")).toBe(commitHash);
    expect(await approvedRef()).toBe(commitHash);
    expect(await git("log", "-1", "--format=%s")).toBe(
      "Design approved (e3ed)",
    );
    expect(await git("status", "--porcelain")).toBe("");
    expect(
      await readFile(path.join(appPath, "spec", "concept.md"), "utf8"),
    ).toContain("Approved by Greta");
  });

  it("generates from the approved design and says what is left", async () => {
    mocks.runSubstratDesignCheck.mockResolvedValue(DELTA);
    mocks.runSubstratCli.mockImplementation(approveWritesLogEntry);
    generate.generateFromApprovedDesign.mockResolvedValue({
      generated: ["migration `0001-add-app_loans`"],
      problems: ["`substrat client` failed"],
    });

    const result = await approveSubstratDesign(input());

    expect(generate.generateFromApprovedDesign).toHaveBeenCalledWith({
      appPath,
      signal: undefined,
    });
    expect(result).toMatchObject({
      generated: ["migration `0001-add-app_loans`"],
      problems: ["`substrat client` failed"],
    });
    expect(await approvedRef()).toBe(result.commitHash);
  });

  it("keeps the approval when generating fails", async () => {
    mocks.runSubstratDesignCheck.mockResolvedValue(DELTA);
    mocks.runSubstratCli.mockImplementation(approveWritesLogEntry);
    generate.generateFromApprovedDesign.mockRejectedValue(new Error("boom"));

    const result = await approveSubstratDesign(input());

    expect(await approvedRef()).toBe(result.commitHash);
    expect(result.generated).toEqual([]);
    expect(result.problems).toEqual([expect.stringContaining("boom")]);
  });

  it("refuses a delta that changed after the user read it", async () => {
    const before = await approvedRef();
    mocks.runSubstratDesignCheck.mockResolvedValue({
      ...DELTA,
      digest: "f00d",
    });
    await expect(approveSubstratDesign(input())).rejects.toMatchObject({
      kind: DyadErrorKind.Conflict,
    });
    expect(mocks.runSubstratCli).not.toHaveBeenCalled();
    expect(await approvedRef()).toBe(before);
  });

  it("refuses when there is nothing to approve", async () => {
    mocks.runSubstratDesignCheck.mockResolvedValue({
      ...DELTA,
      approvable: false,
    });
    await expect(approveSubstratDesign(input())).rejects.toMatchObject({
      kind: DyadErrorKind.Precondition,
    });
  });

  it("refuses a design that doesn't check out", async () => {
    mocks.runSubstratDesignCheck.mockResolvedValue({
      ok: false,
      step: "substrat surface",
      output: "TS1005",
    });
    await expect(approveSubstratDesign(input())).rejects.toMatchObject({
      kind: DyadErrorKind.Precondition,
      message: expect.stringContaining("TS1005"),
    });
  });

  it("commits nothing when Substrat refuses the approval", async () => {
    const before = await approvedRef();
    mocks.runSubstratDesignCheck.mockResolvedValue(DELTA);
    mocks.runSubstratCli.mockResolvedValue(cli(1, "", "digest is stale"));
    await expect(approveSubstratDesign(input())).rejects.toMatchObject({
      kind: DyadErrorKind.Conflict,
      message: expect.stringContaining("digest is stale"),
    });
    expect(await approvedRef()).toBe(before);
    expect(await git("rev-parse", "HEAD")).toBe(before);
  });
});
