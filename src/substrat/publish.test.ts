import os from "node:os";
import path from "node:path";
import { promises as fs } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { runSubstratCli, execGit, gitCommit } = vi.hoisted(() => ({
  runSubstratCli: vi.fn(),
  execGit: vi.fn(),
  gitCommit: vi.fn(),
}));
vi.mock("./cli", () => ({ runSubstratCli }));
vi.mock("@/ipc/utils/git_utils", () => ({ execGit, gitCommit }));

import { substratSlugFrom } from "@/ipc/types/substrat";
import starterPage from "./starter/app/src/App.tsx.txt?raw";
import starterManifest from "./starter/src/manifest.ts.txt?raw";
import starterProvision from "./starter/src/provision.ts.txt?raw";
import {
  acknowledgeSubstratPromotion,
  changeSubstratDomain,
  dashboardUrlFor,
  parseHostnames,
  parseInstall,
  parseLoginList,
  parseReview,
  parseSettings,
  parseWhoami,
  preparePublish,
  pushToSubstrat,
  readPublishState,
  waitsForAPerson,
  withAllowedSessionCall,
  withEntitlementKey,
  withoutAuthLine,
} from "./publish";

const WHOAMI = `signed in as someone
  Egeryd  [t-0wv2mwk4j5]
  Markus  [t-5ra4yxscep]
  The Pool  [the-pool-nnr6kg]
`;

const REVIEW = {
  slug: "dyad-publish-test",
  channel: "prod",
  incoming: { versionId: "01NEW", version: "0.0.1" },
  serving: { versionId: "01OLD", version: "0.0.0" },
  needs: ["--ack-permissions"],
  review: "01OLD:abc",
  command: "substrat promote …",
  text: "permission changes:\n  + app:manage  Manage the app",
};

const STATUS = {
  slug: "dyad-publish-test",
  prod: { versionId: "01OLD", version: "0.0.0", servingVersionId: "01OLD" },
  versions: [],
  waiting: { versionId: "01NEW", version: "0.0.1", needs: [] },
  previews: [],
  failures: [],
};

const APPS = {
  entries: [
    {
      id: "01OTHERID",
      app_scope_id: "01OTHERSCOPE",
      vertical_slug: "t-5ra4yxscep/other",
      name: "Other",
      status: "active",
      hostname: "other-markus.global.substrat.run",
    },
    {
      id: "01REAPEDID",
      app_scope_id: "01REAPEDSCOPE",
      vertical_slug: "t-5ra4yxscep/dyad-publish-test",
      name: "Dyad publish test",
      status: "reaped",
      hostname: null,
    },
    {
      id: "01INSTALLID",
      app_scope_id: "01SCOPE",
      vertical_slug: "t-5ra4yxscep/dyad-publish-test",
      name: "Dyad publish test",
      status: "active",
      hostname: "dyad-publish-test-markus.global.substrat.run",
    },
  ],
};

/** `substrat dashboard apps/<scope>/env`, as the platform answers it. */
const ENV = {
  spec: [
    {
      key: "WITHINGS_CLIENT_ID",
      label: "Client ID",
      description: "From the Withings developer portal",
      placeholder: "",
      required: true,
      secret: false,
      group: "Withings",
    },
    {
      key: "WITHINGS_CLIENT_SECRET",
      label: "Client secret",
      required: true,
      secret: true,
      group: "Withings",
    },
    { key: "GREETING", required: false, secret: false },
  ],
  values: [
    {
      key: "WITHINGS_CLIENT_ID",
      isSecret: false,
      hasValue: true,
      value: "abc123",
    },
    {
      key: "WITHINGS_CLIENT_SECRET",
      isSecret: true,
      hasValue: true,
      value: null,
    },
  ],
  modelCatalog: [],
};

/** `substrat hostnames dyad-publish-test`, as the CLI prints it. */
const HOSTNAMES = `authenticating with browser session (workspace t-5ra4yxscep)
dyad-publish-test-markus.global.substrat.run  app           active *     01SCOPE
todo.example.com                              app           verifying    01SCOPE
elsewhere.example.com                         app           active       01OTHERSCOPE

* = canonical for its (scope, surface)
`;

function ok(stdout: string) {
  return { code: 0, stdout, stderr: "" };
}

/** Answers each CLI command from `answers`, keyed by its first words. */
function cli(answers: Record<string, ReturnType<typeof ok>>) {
  runSubstratCli.mockImplementation(({ args }: { args: string[] }) => {
    const key = Object.keys(answers)
      .sort((a, b) => b.length - a.length)
      .find((prefix) => args.join(" ").startsWith(prefix));
    if (!key) throw new Error(`unexpected substrat ${args.join(" ")}`);
    return Promise.resolve(answers[key]);
  });
}

const SIGNED_IN = {
  "login --list": ok(
    "* https://console.substrat.net/api  browser session  workspace t-0wv2mwk4j5\n",
  ),
  whoami: ok(WHOAMI),
  "status dyad-publish-test": ok(JSON.stringify(STATUS)),
  "dashboard apps": ok(JSON.stringify(APPS)),
  "dashboard apps/01SCOPE/env": ok(JSON.stringify(ENV)),
  "hostnames dyad-publish-test": ok(HOSTNAMES),
  "promote dyad-publish-test --review-only": ok(JSON.stringify(REVIEW)),
};

let appPath: string;

async function writePackage(substrat: Record<string, string>) {
  await fs.writeFile(
    path.join(appPath, "package.json"),
    `${JSON.stringify({ name: "app", substrat }, null, 2)}\n`,
  );
}

beforeEach(async () => {
  appPath = await fs.mkdtemp(path.join(os.tmpdir(), "dyad-substrat-publish-"));
  runSubstratCli.mockReset();
  execGit.mockReset().mockResolvedValue({ exitCode: 0, stdout: "" });
  gitCommit.mockReset().mockResolvedValue("c0ffee");
});

afterEach(async () => {
  await fs.rm(appPath, { recursive: true, force: true });
});

describe("parsing the CLI", () => {
  it("finds the control plane in use", () => {
    expect(
      parseLoginList(
        "  https://other.example/api  token\n* https://console.substrat.net/api  browser session  workspace t-0\n",
      ),
    ).toBe("https://console.substrat.net/api");
    expect(
      parseLoginList(
        "No environments stored — run `substrat login` (add --cp <url> for another control plane)",
      ),
    ).toBeNull();
  });

  it("reads who is signed in and their workspaces", () => {
    expect(parseWhoami(WHOAMI)).toEqual({
      account: "someone",
      workspaces: [
        { name: "Egeryd", id: "t-0wv2mwk4j5" },
        { name: "Markus", id: "t-5ra4yxscep" },
        { name: "The Pool", id: "the-pool-nnr6kg" },
      ],
    });
    expect(parseWhoami("error: no control-plane URL — pass --cp")).toBeNull();
  });

  it("derives the dashboard from the control plane", () => {
    expect(dashboardUrlFor("https://console.substrat.net/api")).toBe(
      "https://app.substrat.net",
    );
    expect(dashboardUrlFor("http://localhost:8787/api")).toBeNull();
    expect(dashboardUrlFor(null)).toBeNull();
  });

  it("reads a review, and refuses one asking for anything but --ack-* flags", () => {
    expect(parseReview(REVIEW)).toEqual({
      versionId: "01NEW",
      version: "0.0.1",
      text: REVIEW.text,
      needs: ["--ack-permissions"],
      review: "01OLD:abc",
    });
    expect(parseReview({ ...REVIEW, needs: ["--force"] })).toBeNull();
    expect(parseReview({ ...REVIEW, review: undefined })).toBeNull();
  });

  it("drops the CLI's instruction to run the acknowledging command", () => {
    const text = [
      "prod serves 01OLD (0.0.0); promoting 01NEW (0.0.1).",
      "",
      "permission changes:",
      "  + app:manage  Manage the app",
      "",
      "a promote needs --ack-permissions: the person who read the above runs",
      "  substrat promote dyad-publish-test --version 01NEW --ack-permissions --review 01OLD:abc",
    ].join("\n");
    expect(parseReview({ ...REVIEW, text })?.text).toBe(
      "prod serves 01OLD (0.0.0); promoting 01NEW (0.0.1).\n\npermission changes:\n  + app:manage  Manage the app",
    );
  });

  it("finds the active install, its address and its dashboard pages", () => {
    const pin = { workspace: "t-5ra4yxscep", slug: "dyad-publish-test" };
    expect(parseInstall(APPS, pin, "https://app.substrat.net")).toEqual({
      install: {
        scopeId: "01SCOPE",
        name: "Dyad publish test",
        dashboardUrl:
          "https://app.substrat.net/t-5ra4yxscep/apps/01SCOPE/overview",
        settingsUrl:
          "https://app.substrat.net/t-5ra4yxscep/apps/01SCOPE/settings",
      },
      url: "https://dyad-publish-test-markus.global.substrat.run",
    });
    expect(
      parseInstall(APPS, { ...pin, workspace: "t-0wv2mwk4j5" }, null),
    ).toBeNull();
    expect(parseInstall(null, pin, null)).toBeNull();
  });

  it("ignores installs that were removed", () => {
    const removed = {
      entries: APPS.entries.filter((e) => e.status !== "active"),
    };
    expect(
      parseInstall(
        removed,
        { workspace: "t-5ra4yxscep", slug: "dyad-publish-test" },
        null,
      ),
    ).toBeNull();
  });

  it("lists the settings, and never a secret's value", () => {
    expect(parseSettings(ENV)).toEqual([
      {
        key: "WITHINGS_CLIENT_ID",
        label: "Client ID",
        description: "From the Withings developer portal",
        group: "Withings",
        required: true,
        secret: false,
        set: true,
        value: "abc123",
      },
      {
        key: "WITHINGS_CLIENT_SECRET",
        label: "Client secret",
        description: null,
        group: "Withings",
        required: true,
        secret: true,
        set: true,
        value: null,
      },
      {
        key: "GREETING",
        label: null,
        description: null,
        group: null,
        required: false,
        secret: false,
        set: false,
        value: null,
      },
    ]);
    // Even if the platform ever returned one.
    const leaky = {
      spec: [{ key: "TOKEN", secret: true }],
      values: [{ key: "TOKEN", hasValue: true, value: "s3cret" }],
    };
    expect(parseSettings(leaky)[0]).toMatchObject({ set: true, value: null });
    expect(parseSettings(null)).toEqual([]);
  });

  it("reads the install's hostnames, and which are the user's own", () => {
    expect(parseHostnames(HOSTNAMES, "01SCOPE")).toEqual([
      {
        hostname: "dyad-publish-test-markus.global.substrat.run",
        surface: "app",
        status: "active",
        canonical: true,
        custom: false,
      },
      {
        hostname: "todo.example.com",
        surface: "app",
        status: "verifying",
        canonical: false,
        custom: true,
      },
    ]);
    expect(parseHostnames("(no hostnames bound)", "01SCOPE")).toEqual([]);
  });

  it("drops the CLI's authentication line", () => {
    expect(
      withoutAuthLine(
        "authenticating with browser session (workspace t)\n✓ x unbound",
      ),
    ).toBe("✓ x unbound");
  });

  it("tells a promotion waiting for a person from a failure", () => {
    expect(
      waitsForAPerson(
        "error: promote failed (409 conflict): promotion changes the permission surface (a → b) — acknowledge it explicitly to promote",
      ),
    ).toBe(true);
    expect(waitsForAPerson("error: build failed: frozen lockfile")).toBe(false);
  });
});

describe("substratSlugFrom", () => {
  it("makes a valid slug of any name", () => {
    expect(substratSlugFrom("Substrat Todo")).toBe("substrat-todo");
    expect(substratSlugFrom("Mälarvillan & co")).toBe("malarvillan-co");
    expect(substratSlugFrom("--x--")).toBe("x");
    expect(substratSlugFrom("___")).toBeNull();
    expect(substratSlugFrom("a".repeat(80))).toHaveLength(63);
  });
});

describe("withAllowedSessionCall", () => {
  /** The starter page as apps started before it marked the call have it. */
  const unmarked = starterPage
    .split("\n")
    .filter((line) => !/boundary-lint-(allow|end) R14/.test(line))
    .join("\n");

  it("marks the starter's session call exactly as the starter now does", () => {
    expect(unmarked).not.toBe(starterPage);
    expect(withAllowedSessionCall(unmarked)).toBe(starterPage);
  });

  it("leaves a page alone once it is marked, or when it has no such call", () => {
    expect(withAllowedSessionCall(starterPage)).toBeNull();
    expect(withAllowedSessionCall("export const x = 1;\n")).toBeNull();
  });
});

/** The starter's two files as an app started before the key was its slug. */
const oldKeyFiles = () => ({
  manifest: starterManifest.replace("__ENTITLEMENT_KEY__", "app"),
  provision: starterProvision.replace("__ENTITLEMENT_KEY__", "app"),
});

describe("withEntitlementKey", () => {
  it("gates an older starter's module on the app's slug", () => {
    expect(withEntitlementKey(oldKeyFiles(), "substrat-todo")).toEqual({
      manifest: starterManifest.replace("__ENTITLEMENT_KEY__", "substrat-todo"),
      provision: starterProvision.replace(
        "__ENTITLEMENT_KEY__",
        "substrat-todo",
      ),
    });
  });

  it("keeps the engines' keys the app composes", () => {
    const files = {
      manifest: "  entitlementKey: 'shop',\n",
      provision:
        "export const ENTITLEMENT_KEYS = ['workorder', 'invoicing', 'shop'];\n",
    };
    expect(withEntitlementKey(files, "bikes")?.provision).toBe(
      "export const ENTITLEMENT_KEYS = ['workorder', 'invoicing', 'bikes'];\n",
    );
  });

  it("repairs a key list an edit put back to the starter's key", () => {
    const files = {
      manifest: starterManifest.replace("__ENTITLEMENT_KEY__", "substrat-todo"),
      provision: starterProvision.replace("__ENTITLEMENT_KEY__", "app"),
    };
    expect(withEntitlementKey(files, "substrat-todo")).toEqual({
      manifest: files.manifest,
      provision: starterProvision.replace(
        "__ENTITLEMENT_KEY__",
        "substrat-todo",
      ),
    });
  });

  it("leaves the files alone when the key already is the slug, or they're not the starter's", () => {
    const files = {
      manifest: starterManifest.replace("__ENTITLEMENT_KEY__", "todo"),
      provision: starterProvision.replace("__ENTITLEMENT_KEY__", "todo"),
    };
    expect(withEntitlementKey(files, "todo")).toBeNull();
    expect(
      withEntitlementKey({ manifest: "", provision: files.provision }, "x"),
    ).toBeNull();
  });
});

describe("readPublishState", () => {
  it("reads the slug from the package name when none is set", async () => {
    await fs.writeFile(
      path.join(appPath, "package.json"),
      JSON.stringify({ name: "@acme/demo-meridian", substrat: {} }),
    );
    cli({ "login --list": ok("No environments stored") });
    await expect(readPublishState(appPath)).resolves.toMatchObject({
      slug: "meridian",
    });
  });

  it("is signed out when the CLI stores no login", async () => {
    await writePackage({ slug: "dyad-publish-test" });
    cli({
      "login --list": ok("No environments stored — run `substrat login`"),
    });
    await expect(readPublishState(appPath)).resolves.toMatchObject({
      signedIn: false,
      error: null,
      slug: "dyad-publish-test",
      workspace: null,
    });
  });

  it("says so when the session no longer works", async () => {
    await writePackage({ slug: "dyad-publish-test" });
    cli({
      ...SIGNED_IN,
      whoami: { code: 1, stdout: "", stderr: "error: 401 unauthorized" },
    });
    await expect(readPublishState(appPath)).resolves.toMatchObject({
      signedIn: false,
      error: "error: 401 unauthorized",
    });
  });

  it("lists the workspaces until the app is pinned to one", async () => {
    await writePackage({ slug: "dyad-publish-test" });
    cli(SIGNED_IN);
    const state = await readPublishState(appPath);
    expect(state).toMatchObject({
      signedIn: true,
      account: "someone",
      workspace: null,
      live: null,
      review: null,
      dashboardUrl: "https://app.substrat.net",
    });
    expect(state.workspaces).toHaveLength(3);
    expect(runSubstratCli).not.toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.arrayContaining(["status"]),
      }),
    );
  });

  it("shows the live version, the address and what is waiting", async () => {
    await writePackage({ slug: "dyad-publish-test", tenant: "t-5ra4yxscep" });
    cli(SIGNED_IN);
    await expect(readPublishState(appPath)).resolves.toMatchObject({
      workspace: "t-5ra4yxscep",
      live: { versionId: "01OLD", version: "0.0.0" },
      url: "https://dyad-publish-test-markus.global.substrat.run",
      review: { versionId: "01NEW", needs: ["--ack-permissions"] },
      installUrl: "https://app.substrat.net/t-5ra4yxscep/apps/new",
      install: { scopeId: "01SCOPE" },
      settings: [
        { key: "WITHINGS_CLIENT_ID" },
        { key: "WITHINGS_CLIENT_SECRET", value: null },
        { key: "GREETING" },
      ],
      hostnames: [
        { hostname: "dyad-publish-test-markus.global.substrat.run" },
        { hostname: "todo.example.com" },
      ],
    });
  });

  it("links to the install page until the app is installed", async () => {
    await writePackage({ slug: "dyad-publish-test", tenant: "t-5ra4yxscep" });
    cli({
      ...SIGNED_IN,
      "dashboard apps": ok(JSON.stringify({ entries: [] })),
      "dashboard catalog": ok(
        JSON.stringify([
          { slug: "t-5ra4yxscep/substrat-todo", name: "Substrat Todo" },
          { slug: "t-5ra4yxscep/dyad-publish-test", name: "Dyad publish test" },
        ]),
      ),
    });
    const state = await readPublishState(appPath);
    expect(state).toMatchObject({
      live: { version: "0.0.0" },
      install: null,
      // The install page lists it by this name, among look-alikes.
      catalogName: "Dyad publish test",
      url: null,
      installUrl: "https://app.substrat.net/t-5ra4yxscep/apps/new",
      settings: [],
      hostnames: [],
    });
    expect(runSubstratCli).not.toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.arrayContaining(["hostnames"]),
      }),
    );
  });

  it("has no status before the first push", async () => {
    await writePackage({ slug: "dyad-publish-test", tenant: "t-5ra4yxscep" });
    cli({
      ...SIGNED_IN,
      "status dyad-publish-test": {
        code: 1,
        stdout: "",
        stderr: "error: 404 not found",
      },
      "dashboard apps": ok(JSON.stringify({ entries: [] })),
    });
    await expect(readPublishState(appPath)).resolves.toMatchObject({
      signedIn: true,
      live: null,
      url: null,
      review: null,
    });
  });
});

describe("preparePublish", () => {
  it("pins the first workspace, updates the entry and commits both", async () => {
    await writePackage({ slug: "dyad-publish-test" });
    cli({ entry: ok("wrote src/worker.generated.ts") });
    execGit.mockResolvedValue({ exitCode: 0, stdout: " M package.json\n" });
    await expect(
      preparePublish({ appPath, workspace: "t-5ra4yxscep" }),
    ).resolves.toEqual({ slug: "dyad-publish-test" });
    const pkg = JSON.parse(
      await fs.readFile(path.join(appPath, "package.json"), "utf8"),
    );
    expect(pkg.substrat).toEqual({
      slug: "dyad-publish-test",
      tenant: "t-5ra4yxscep",
    });
    expect(gitCommit).toHaveBeenCalledWith({
      path: appPath,
      message: "Publish to the Substrat workspace t-5ra4yxscep",
      paths: ["package.json", "src/worker.generated.ts"],
    });
  });

  it("marks an older starter page's session call and commits it too", async () => {
    await writePackage({ slug: "dyad-publish-test", tenant: "t-5ra4yxscep" });
    await fs.mkdir(path.join(appPath, "app", "src"), { recursive: true });
    await fs.writeFile(
      path.join(appPath, "app", "src", "App.tsx"),
      starterPage
        .split("\n")
        .filter((line) => !/boundary-lint-(allow|end) R14/.test(line))
        .join("\n"),
    );
    cli({ entry: ok("") });
    execGit.mockResolvedValue({ exitCode: 0, stdout: " M app/src/App.tsx\n" });
    await preparePublish({ appPath, workspace: "t-5ra4yxscep" });
    await expect(
      fs.readFile(path.join(appPath, "app", "src", "App.tsx"), "utf8"),
    ).resolves.toBe(starterPage);
    expect(gitCommit).toHaveBeenCalledWith({
      path: appPath,
      message: "Prepare the app for publishing",
      paths: ["package.json", "src/worker.generated.ts", "app/src/App.tsx"],
    });
  });

  it("gates an older starter's module on the slug and commits it too", async () => {
    await writePackage({ slug: "dyad-publish-test", tenant: "t-5ra4yxscep" });
    await fs.mkdir(path.join(appPath, "src"), { recursive: true });
    const { manifest, provision } = oldKeyFiles();
    await fs.writeFile(path.join(appPath, "src", "manifest.ts"), manifest);
    await fs.writeFile(path.join(appPath, "src", "provision.ts"), provision);
    cli({ entry: ok("") });
    execGit.mockResolvedValue({ exitCode: 0, stdout: " M src/manifest.ts\n" });
    await preparePublish({ appPath, workspace: "t-5ra4yxscep" });
    await expect(
      fs.readFile(path.join(appPath, "src", "manifest.ts"), "utf8"),
    ).resolves.toContain("entitlementKey: 'dyad-publish-test',");
    await expect(
      fs.readFile(path.join(appPath, "src", "provision.ts"), "utf8"),
    ).resolves.toContain("ENTITLEMENT_KEYS = ['dyad-publish-test'];");
    expect(gitCommit).toHaveBeenCalledWith({
      path: appPath,
      message: "Prepare the app for publishing",
      paths: [
        "package.json",
        "src/worker.generated.ts",
        "src/manifest.ts",
        "src/provision.ts",
      ],
    });
  });

  it("commits nothing when nothing changed", async () => {
    await writePackage({ slug: "dyad-publish-test", tenant: "t-5ra4yxscep" });
    cli({ entry: ok("") });
    await preparePublish({ appPath, workspace: "t-5ra4yxscep" });
    expect(gitCommit).not.toHaveBeenCalled();
  });

  it("never moves a pinned app to another workspace", async () => {
    await writePackage({ slug: "dyad-publish-test", tenant: "t-5ra4yxscep" });
    await expect(
      preparePublish({ appPath, workspace: "t-0wv2mwk4j5" }),
    ).rejects.toThrow("publishes to the workspace t-5ra4yxscep");
    expect(runSubstratCli).not.toHaveBeenCalled();
  });

  it("pins the slug Substrat would read from the package name", async () => {
    await fs.writeFile(
      path.join(appPath, "package.json"),
      JSON.stringify({ name: "substrat-todo", substrat: {} }),
    );
    cli({ entry: ok("") });
    await expect(
      preparePublish({ appPath, workspace: "t-5ra4yxscep" }),
    ).resolves.toEqual({ slug: "substrat-todo" });
    const pkg = JSON.parse(
      await fs.readFile(path.join(appPath, "package.json"), "utf8"),
    );
    expect(pkg.substrat).toEqual({
      slug: "substrat-todo",
      tenant: "t-5ra4yxscep",
    });
  });

  it("publishes under the slug the user chose", async () => {
    await writePackage({});
    cli({ entry: ok("") });
    await expect(
      preparePublish({ appPath, workspace: "t-5ra4yxscep", slug: "todos" }),
    ).resolves.toEqual({ slug: "todos" });
  });

  it("never renames a pinned app", async () => {
    await writePackage({ slug: "dyad-publish-test", tenant: "t-5ra4yxscep" });
    await expect(
      preparePublish({
        appPath,
        workspace: "t-5ra4yxscep",
        slug: "renamed",
      }),
    ).rejects.toThrow("published as dyad-publish-test");
  });

  it("refuses an app it can't name", async () => {
    await fs.writeFile(
      path.join(appPath, "package.json"),
      JSON.stringify({ name: "___", substrat: {} }),
    );
    await expect(
      preparePublish({ appPath, workspace: "t-5ra4yxscep" }),
    ).rejects.toThrow("Choose a name for the app on Substrat");
    expect(runSubstratCli).not.toHaveBeenCalled();
  });
});

describe("pushToSubstrat", () => {
  beforeEach(() =>
    writePackage({ slug: "dyad-publish-test", tenant: "t-5ra4yxscep" }),
  );

  it("pushes and promotes to prod in the pinned workspace", async () => {
    cli({
      ...SIGNED_IN,
      "push --promote prod": ok("✓ t-5ra4yxscep/dyad-publish-test → prod"),
      "status dyad-publish-test": ok(
        JSON.stringify({ ...STATUS, waiting: null }),
      ),
    });
    const result = await pushToSubstrat({
      appPath,
      workspace: "t-5ra4yxscep",
    });
    expect(result.outcome).toBe("published");
    expect(runSubstratCli).toHaveBeenCalledWith(
      expect.objectContaining({
        args: ["push", "--promote", "prod", "--tenant", "t-5ra4yxscep"],
      }),
    );
  });

  it("stops at a promotion that needs a person", async () => {
    cli({
      ...SIGNED_IN,
      "push --promote prod": {
        code: 1,
        stdout: "",
        stderr:
          "error: promote failed (409 conflict): … acknowledge it explicitly to promote",
      },
    });
    const result = await pushToSubstrat({
      appPath,
      workspace: "t-5ra4yxscep",
    });
    expect(result.outcome).toBe("waiting");
    expect(result.state.review?.versionId).toBe("01NEW");
  });

  it("reports any other failure as one", async () => {
    cli({
      ...SIGNED_IN,
      "push --promote prod": {
        code: 1,
        stdout: "",
        stderr: "error: boundary-lint R14",
      },
    });
    const result = await pushToSubstrat({
      appPath,
      workspace: "t-5ra4yxscep",
    });
    expect(result.outcome).toBe("failed");
    expect(result.output).toContain("R14");
  });
});

describe("acknowledgeSubstratPromotion", () => {
  beforeEach(() =>
    writePackage({ slug: "dyad-publish-test", tenant: "t-5ra4yxscep" }),
  );

  it("promotes with exactly the flags the diff needs", async () => {
    cli({
      ...SIGNED_IN,
      "promote dyad-publish-test --version": ok("✓ prod now points at 0.0.1"),
    });
    const result = await acknowledgeSubstratPromotion({
      appPath,
      versionId: "01NEW",
      review: "01OLD:abc",
    });
    expect(result.outcome).toBe("published");
    expect(runSubstratCli).toHaveBeenCalledWith(
      expect.objectContaining({
        args: [
          "promote",
          "dyad-publish-test",
          "--version",
          "01NEW",
          "--ack-permissions",
          "--review",
          "01OLD:abc",
          "--tenant",
          "t-5ra4yxscep",
        ],
      }),
    );
  });

  it("refuses when the diff changed after the user read it", async () => {
    cli(SIGNED_IN);
    await expect(
      acknowledgeSubstratPromotion({
        appPath,
        versionId: "01NEW",
        review: "01OLD:stale",
      }),
    ).rejects.toThrow("changed after you read it");
    expect(runSubstratCli).not.toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.arrayContaining(["--ack-permissions"]),
      }),
    );
  });
});

describe("changeSubstratDomain", () => {
  beforeEach(async () => {
    await writePackage({ slug: "dyad-publish-test", tenant: "t-5ra4yxscep" });
  });

  function commandsRun(): string[] {
    return runSubstratCli.mock.calls
      .map(([{ args }]) => (args as string[]).join(" "))
      .filter((command) => /^hostnames (bind|verify|unbind)/.test(command));
  }

  it("adds the user's domain to exactly this install", async () => {
    cli({
      ...SIGNED_IN,
      "hostnames bind": ok(
        "authenticating with browser session\n✓ shop.example.com recorded (verifying) for surface 'app'\nPublish these DNS records",
      ),
    });
    const result = await changeSubstratDomain({
      appPath,
      action: { kind: "add", domain: "Shop.Example.com" },
    });
    expect(commandsRun()).toEqual([
      "hostnames bind dyad-publish-test --surface app --domain shop.example.com --scope 01SCOPE --tenant t-5ra4yxscep",
    ]);
    expect(result.ok).toBe(true);
    expect(result.output).toBe(
      "✓ shop.example.com recorded (verifying) for surface 'app'\nPublish these DNS records",
    );
  });

  it("re-checks and removes only the user's own domains", async () => {
    cli({
      ...SIGNED_IN,
      "hostnames verify": ok("  todo.example.com is verifying"),
      "hostnames unbind": ok("✓ todo.example.com unbound"),
    });
    await changeSubstratDomain({
      appPath,
      action: { kind: "check", hostname: "todo.example.com" },
    });
    await changeSubstratDomain({
      appPath,
      action: { kind: "remove", hostname: "todo.example.com" },
    });
    expect(commandsRun()).toEqual([
      "hostnames verify todo.example.com --tenant t-5ra4yxscep",
      "hostnames unbind todo.example.com --tenant t-5ra4yxscep",
    ]);
    await expect(
      changeSubstratDomain({
        appPath,
        action: {
          kind: "remove",
          hostname: "dyad-publish-test-markus.global.substrat.run",
        },
      }),
    ).rejects.toThrow("isn't one of this app's own domains");
    await expect(
      changeSubstratDomain({
        appPath,
        action: { kind: "remove", hostname: "elsewhere.example.com" },
      }),
    ).rejects.toThrow("isn't one of this app's own domains");
    expect(commandsRun()).toHaveLength(2);
  });

  it("refuses a Substrat hostname or one already bound", async () => {
    cli(SIGNED_IN);
    await expect(
      changeSubstratDomain({
        appPath,
        action: { kind: "add", domain: "mine.global.substrat.run" },
      }),
    ).rejects.toThrow("a domain you own");
    await expect(
      changeSubstratDomain({
        appPath,
        action: { kind: "add", domain: "todo.example.com" },
      }),
    ).rejects.toThrow("already points at this app");
    expect(commandsRun()).toEqual([]);
  });

  it("needs the app installed first", async () => {
    cli({
      ...SIGNED_IN,
      "dashboard apps": ok(JSON.stringify({ entries: [] })),
      "dashboard catalog": ok(JSON.stringify([])),
    });
    await expect(
      changeSubstratDomain({
        appPath,
        action: { kind: "add", domain: "shop.example.com" },
      }),
    ).rejects.toThrow("Install the app");
  });
});
