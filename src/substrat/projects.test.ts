import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { exec } from "dugite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { gitClone } = vi.hoisted(() => ({ gitClone: vi.fn() }));
vi.mock("./cli", () => ({
  runSubstratCli: vi.fn(),
  resolveSubstratCliScript: vi.fn(),
  getSubstratCliEnv: () => ({}),
}));
vi.mock("@/ipc/utils/git_utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/ipc/utils/git_utils")>()),
  gitClone,
}));

import {
  cloneSubstratProject,
  listSubstratProjects,
  matchDyadApp,
  parseDeployments,
  type SubstratCliRunner,
} from "./projects";
import { parseJsonArray } from "./publish";

const WS = "t-5ra4yxscep";

function version(
  id: string,
  v: string,
  createdAt: string,
  gitRepo?: string,
): Record<string, unknown> {
  return {
    id,
    version: v,
    createdAt,
    origin: gitRepo
      ? { source: "git", gitRepo, gitCommit: "abc", gitRef: "main" }
      : { source: "cli", gate: "passed" },
  };
}

/** What `substrat dashboard deployments` printed for the account. */
const DEPLOYMENTS = `authenticating with https://console.substrat.net/api
${JSON.stringify([
  {
    slug: `${WS}/stride`,
    name: "Stride",
    versions: [
      version("V35", "0.0.35", "2026-12-02T13:15:20.752Z"),
      version("V34", "0.0.34", "2026-12-02T07:14:22.083Z"),
      version(
        "V0",
        "0.0.0",
        "2026-08-22T22:07:35.534Z",
        "markusahlstrand/stride",
      ),
    ],
    channels: [{ channel: "prod", versionId: "V34", servingVersionId: "V34" }],
  },
  {
    slug: `${WS}/substrat-todo`,
    name: "Substrat Todo",
    versions: [
      version("T1", "0.0.1", "2026-12-12T12:56:24.041Z"),
      version("T5", "0.0.5", "2026-12-12T13:32:06.948Z"),
    ],
    channels: [{ channel: "prod", versionId: "T5", servingVersionId: "T5" }],
  },
  {
    slug: `${WS}/leaky`,
    name: "Leaky",
    versions: [
      version("L1", "0.0.1", "2026-12-01T00:00:00.000Z", "x/y; rm -rf /"),
    ],
    channels: [],
  },
  { slug: "t-other/stride", name: "Someone else's", versions: [] },
  { slug: `${WS}/Not A Slug`, name: "Bad", versions: [] },
])}
`;

describe("parseJsonArray", () => {
  it("reads the array past log lines", () => {
    expect(parseJsonArray('note\n[{"a":1}]\n')).toEqual([{ a: 1 }]);
  });

  it("is null for anything else", () => {
    expect(parseJsonArray("no json here")).toBeNull();
    expect(parseJsonArray("[not json")).toBeNull();
  });
});

describe("parseDeployments", () => {
  it("lists the workspace's own apps, newest version first, by name", () => {
    expect(parseDeployments(DEPLOYMENTS, WS)).toEqual([
      {
        workspace: WS,
        slug: "leaky",
        name: "Leaky",
        version: "0.0.1",
        updatedAt: "2026-12-01T00:00:00.000Z",
        liveVersion: null,
        // Not an `owner/repo`, so nothing Dyad would clone.
        gitRepo: null,
      },
      {
        workspace: WS,
        slug: "stride",
        name: "Stride",
        version: "0.0.35",
        updatedAt: "2026-12-02T13:15:20.752Z",
        // Installs still run 0.0.34.
        liveVersion: "0.0.34",
        gitRepo: "markusahlstrand/stride",
      },
      {
        workspace: WS,
        slug: "substrat-todo",
        name: "Substrat Todo",
        version: "0.0.5",
        updatedAt: "2026-12-12T13:32:06.948Z",
        liveVersion: null,
        gitRepo: null,
      },
    ]);
  });

  it("is null when the output holds no list", () => {
    expect(parseDeployments("error: not signed in", WS)).toBeNull();
  });
});

describe("matchDyadApp", () => {
  const project = { slug: "stride", workspace: WS };

  it("matches an app pinned to the project's workspace", () => {
    expect(
      matchDyadApp(project, [
        { id: 1, slug: "stride", workspace: "t-other" },
        { id: 2, slug: "stride", workspace: WS },
      ]),
    ).toBe(2);
  });

  it("matches an app not published yet by its slug", () => {
    expect(
      matchDyadApp(project, [{ id: 3, slug: "stride", workspace: null }]),
    ).toBe(3);
  });

  it("prefers the pinned app over an unpinned one", () => {
    expect(
      matchDyadApp(project, [
        { id: 3, slug: "stride", workspace: null },
        { id: 2, slug: "stride", workspace: WS },
      ]),
    ).toBe(2);
  });

  it("doesn't match an app pinned elsewhere or with another slug", () => {
    expect(
      matchDyadApp(project, [
        { id: 1, slug: "stride", workspace: "t-other" },
        { id: 4, slug: "triangle", workspace: WS },
      ]),
    ).toBeNull();
  });
});

function runner(
  answers: Record<string, { code: number; stdout: string; stderr?: string }>,
): SubstratCliRunner & { calls: string[][] } {
  const calls: string[][] = [];
  const run = async (args: string[]) => {
    calls.push(args);
    const answer = answers[args.join(" ")];
    if (!answer) throw new Error(`unexpected: substrat ${args.join(" ")}`);
    return { stderr: "", ...answer };
  };
  return Object.assign(run, { calls });
}

const SIGNED_IN = "* https://console.substrat.net/api  browser session\n";

describe("listSubstratProjects", () => {
  it("is signed out when no control plane is in use", async () => {
    const run = runner({ "login --list": { code: 0, stdout: "" } });
    await expect(listSubstratProjects({ run, dyadApps: [] })).resolves.toEqual({
      signedIn: false,
      account: null,
      error: null,
      workspaces: [],
    });
  });

  it("says why when the session expired", async () => {
    const run = runner({
      "login --list": { code: 0, stdout: SIGNED_IN },
      whoami: { code: 1, stdout: "", stderr: "session expired" },
    });
    const list = await listSubstratProjects({ run, dyadApps: [] });
    expect(list.signedIn).toBe(false);
    expect(list.error).toBe("session expired");
  });

  it("lists each workspace's apps and marks the ones Dyad has", async () => {
    const run = runner({
      "login --list": { code: 0, stdout: SIGNED_IN },
      whoami: {
        code: 0,
        stdout: `signed in as someone\n  Markus  [${WS}]\n  Pool  [t-pool]\n`,
      },
      [`dashboard deployments --tenant ${WS}`]: {
        code: 0,
        stdout: DEPLOYMENTS,
      },
      "dashboard deployments --tenant t-pool": {
        code: 1,
        stdout: "",
        stderr: "forbidden",
      },
    });
    const list = await listSubstratProjects({
      run,
      dyadApps: [{ id: 7, slug: "substrat-todo", workspace: WS }],
    });

    expect(list.signedIn).toBe(true);
    expect(list.account).toBe("someone");
    const [markus, pool] = list.workspaces;
    expect(markus).toMatchObject({ id: WS, name: "Markus", error: null });
    expect(
      markus.projects.map((p) => [p.slug, p.dyadAppId, p.gitRepo]),
    ).toEqual([
      ["leaky", null, null],
      ["stride", null, "markusahlstrand/stride"],
      ["substrat-todo", 7, null],
    ]);
    expect(pool).toMatchObject({ id: "t-pool", error: "forbidden" });
    expect(pool.projects).toEqual([]);
  });
});

describe("cloneSubstratProject", () => {
  let root: string;
  let appPath: string;

  /** `gitClone` checks out a repository whose package.json is `pkg`. */
  function cloneOf(pkg: Record<string, unknown> | null) {
    gitClone.mockImplementation(async ({ path: dir }: { path: string }) => {
      await mkdir(dir, { recursive: true });
      const git = (...args: string[]) =>
        exec(
          ["-c", "user.name=Test", "-c", "user.email=t@example.test", ...args],
          dir,
        );
      await git("init", "-q", "-b", "trunk");
      if (pkg) {
        await writeFile(path.join(dir, "package.json"), JSON.stringify(pkg));
      } else {
        await writeFile(path.join(dir, "README.md"), "monorepo");
      }
      await git("add", ".");
      await git("commit", "-q", "-m", "init");
    });
  }

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "substrat-clone-"));
    appPath = path.join(root, "stride");
    gitClone.mockReset();
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const exists = (p: string) =>
    stat(p).then(
      () => true,
      () => false,
    );

  it("clones the app's repository and returns its branch", async () => {
    cloneOf({ name: "stride", substrat: { slug: "stride", tenant: WS } });
    await expect(
      cloneSubstratProject({
        gitRepo: "markusahlstrand/stride",
        slug: "stride",
        workspace: WS,
        appPath,
      }),
    ).resolves.toEqual({ branch: "trunk" });
    expect(gitClone).toHaveBeenCalledWith(
      expect.objectContaining({
        path: appPath,
        url: "https://github.com/markusahlstrand/stride.git",
      }),
    );
  });

  it("takes a repository not pinned to a workspace yet", async () => {
    cloneOf({ name: "stride", substrat: { slug: "stride" } });
    await expect(
      cloneSubstratProject({
        gitRepo: "markusahlstrand/stride",
        slug: "stride",
        workspace: WS,
        appPath,
      }),
    ).resolves.toEqual({ branch: "trunk" });
  });

  it.each([
    ["has no Substrat app at its root", null, /no Substrat app at its root/],
    [
      "holds another app",
      { name: "x", substrat: { slug: "triangle", tenant: WS } },
      /holds the Substrat app "triangle"/,
    ],
    [
      "publishes to another workspace",
      { name: "x", substrat: { slug: "stride", tenant: "t-other" } },
      /to the workspace t-other/,
    ],
  ])("removes a clone that %s", async (_, pkg, message) => {
    cloneOf(pkg);
    await expect(
      cloneSubstratProject({
        gitRepo: "markusahlstrand/canopy",
        slug: "stride",
        workspace: WS,
        appPath,
      }),
    ).rejects.toThrow(message);
    expect(await exists(appPath)).toBe(false);
  });

  it("refuses a folder that already exists, and leaves it", async () => {
    await mkdir(appPath);
    await writeFile(path.join(appPath, "mine.txt"), "keep");
    await expect(
      cloneSubstratProject({
        gitRepo: "markusahlstrand/stride",
        slug: "stride",
        workspace: WS,
        appPath,
      }),
    ).rejects.toThrow(/already exists/);
    expect(gitClone).not.toHaveBeenCalled();
    expect(await exists(path.join(appPath, "mine.txt"))).toBe(true);
  });

  it("refuses something that isn't owner/repo", async () => {
    await expect(
      cloneSubstratProject({
        gitRepo: "../../etc",
        slug: "stride",
        workspace: WS,
        appPath,
      }),
    ).rejects.toThrow(/isn't a GitHub repository/);
    expect(gitClone).not.toHaveBeenCalled();
  });
});
