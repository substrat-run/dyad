import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { exec } from "dugite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { runSubstratCli } = vi.hoisted(() => ({ runSubstratCli: vi.fn() }));
vi.mock("./cli", () => ({ runSubstratCli }));

import { pushToSubstrat, readPublishChanges } from "./publish";

let appPath: string;

const git = async (...args: string[]) => {
  const run = await exec(
    ["-c", "user.name=Test", "-c", "user.email=test@example.test", ...args],
    appPath,
  );
  expect(run.exitCode, run.stderr).toBe(0);
  return run.stdout.trim();
};

async function commit(file: string, subject: string) {
  await writeFile(path.join(appPath, file), subject);
  await git("add", file);
  await git("commit", "-q", "-m", subject);
  return git("rev-parse", "HEAD");
}

function ok(stdout: string) {
  return { code: 0, stdout, stderr: "" };
}

/** Substrat after a push: `live` is what prod serves, `waiting` a version waiting for a person. */
function platform({
  push,
  live,
  waiting,
}: {
  push: { code: number; stdout: string; stderr: string };
  live: string;
  waiting?: string;
}) {
  const answers: Record<string, ReturnType<typeof ok>> = {
    "login --list": ok(
      "* https://console.substrat.net/api  browser session  workspace t-1\n",
    ),
    whoami: ok("signed in as someone\n  Mine  [t-1]\n"),
    "push --promote prod": push,
    "status todo": ok(
      JSON.stringify({
        prod: { versionId: live, version: "0.0.1", servingVersionId: live },
        waiting: waiting
          ? { versionId: waiting, version: "0.0.2", needs: [] }
          : null,
      }),
    ),
    "dashboard apps": ok(JSON.stringify({ entries: [] })),
    "dashboard catalog": ok(JSON.stringify([])),
    "promote todo --review-only": ok(
      JSON.stringify({
        incoming: { versionId: waiting, version: "0.0.2" },
        needs: ["--ack-permissions"],
        review: "tok",
        text: "permission changes",
      }),
    ),
  };
  runSubstratCli.mockImplementation(({ args }: { args: string[] }) => {
    const key = Object.keys(answers)
      .sort((a, b) => b.length - a.length)
      .find((prefix) => args.join(" ").startsWith(prefix));
    if (!key) throw new Error(`unexpected substrat ${args.join(" ")}`);
    return Promise.resolve(answers[key]);
  });
}

beforeEach(async () => {
  appPath = await mkdtemp(path.join(os.tmpdir(), "dyad-substrat-changes-"));
  runSubstratCli.mockReset();
  await git("init", "-q");
  await writeFile(
    path.join(appPath, "package.json"),
    JSON.stringify({ name: "todo", substrat: { slug: "todo", tenant: "t-1" } }),
  );
  await git("add", "package.json");
  await git("commit", "-q", "-m", "Start");
});

afterEach(async () => {
  await rm(appPath, { recursive: true, force: true });
});

describe("pushToSubstrat", () => {
  it("records the commit a version that went live was built from", async () => {
    const head = await git("rev-parse", "HEAD");
    platform({ push: ok("✓ live"), live: "01LIVE" });
    await pushToSubstrat({ appPath, workspace: "t-1" });
    await expect(
      git("rev-parse", "refs/substrat/versions/01LIVE"),
    ).resolves.toBe(head);
  });

  it("records a version waiting for a person too", async () => {
    const head = await git("rev-parse", "HEAD");
    platform({
      push: { code: 1, stdout: "", stderr: "waiting for a person" },
      live: "01OLD",
      waiting: "01NEW",
    });
    const result = await pushToSubstrat({ appPath, workspace: "t-1" });
    expect(result.outcome).toBe("waiting");
    await expect(
      git("rev-parse", "refs/substrat/versions/01NEW"),
    ).resolves.toBe(head);
    await expect(
      git("for-each-ref", "refs/substrat/versions/01OLD"),
    ).resolves.toBe("");
  });

  it("records nothing when the push failed", async () => {
    platform({
      push: { code: 1, stdout: "", stderr: "build failed" },
      live: "01LIVE",
    });
    await pushToSubstrat({ appPath, workspace: "t-1" });
    await expect(git("for-each-ref", "refs/substrat/versions/")).resolves.toBe(
      "",
    );
  });
});

describe("readPublishChanges", () => {
  it("lists the commits since a version, newest first", async () => {
    const published = await git("rev-parse", "HEAD");
    await git("update-ref", "refs/substrat/versions/01LIVE", published);
    await commit("a.ts", "Add due dates");
    await commit("b.ts", "Show overdue tasks in red");

    const changes = await readPublishChanges(appPath, "01LIVE");
    expect(changes).toMatchObject({
      versionId: "01LIVE",
      known: true,
      moreCommits: 0,
      uncommitted: false,
    });
    expect(changes.commits.map((c) => c.subject)).toEqual([
      "Show overdue tasks in red",
      "Add due dates",
    ]);
  });

  it("counts what it doesn't list, and edits not committed", async () => {
    await git("update-ref", "refs/substrat/versions/01LIVE", "HEAD");
    for (let i = 1; i <= 7; i++) await commit(`f${i}.ts`, `Change ${i}`);
    await writeFile(path.join(appPath, "draft.ts"), "wip");

    const changes = await readPublishChanges(appPath, "01LIVE");
    expect(changes.commits).toHaveLength(5);
    expect(changes.moreCommits).toBe(2);
    expect(changes.uncommitted).toBe(true);
  });

  it("is up to date right after a publish", async () => {
    await git("update-ref", "refs/substrat/versions/01LIVE", "HEAD");
    await expect(readPublishChanges(appPath, "01LIVE")).resolves.toEqual({
      versionId: "01LIVE",
      known: true,
      commits: [],
      moreCommits: 0,
      uncommitted: false,
    });
  });

  it("compares with the last version Dyad published when none is named", async () => {
    platform({ push: ok("✓ live"), live: "01FIRST" });
    await pushToSubstrat({ appPath, workspace: "t-1" });
    await commit("a.ts", "Second");
    platform({ push: ok("✓ live"), live: "01SECOND" });
    await pushToSubstrat({ appPath, workspace: "t-1" });
    await commit("b.ts", "Third");

    const changes = await readPublishChanges(appPath);
    expect(changes.versionId).toBe("01SECOND");
    expect(changes.commits.map((c) => c.subject)).toEqual(["Third"]);
  });

  it("doesn't know about a version Dyad didn't publish", async () => {
    await expect(
      readPublishChanges(appPath, "01ELSEWHERE"),
    ).resolves.toMatchObject({ known: false, versionId: "01ELSEWHERE" });
    await expect(readPublishChanges(appPath)).resolves.toMatchObject({
      known: false,
      versionId: null,
    });
    await expect(
      readPublishChanges(appPath, "../../HEAD"),
    ).resolves.toMatchObject({ known: false });
  });
});
