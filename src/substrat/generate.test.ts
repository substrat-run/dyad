import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { exec } from "dugite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  spawnStreaming: vi.fn(),
  runSubstratCli: vi.fn(),
}));
vi.mock("@/ipc/utils/spawn_streaming", () => ({
  spawnStreaming: mocks.spawnStreaming,
}));
vi.mock("./cli", () => ({
  getSubstratCliEnv: () => ({ PATH: "/managed" }),
  runSubstratCli: mocks.runSubstratCli,
}));
vi.mock("@/ipc/utils/git_author", () => ({
  getGitAuthor: async () => ({ name: "Dyad", email: "git@dyad.test" }),
}));

import {
  appendMigration,
  generateFromApprovedDesign,
  scriptError,
} from "./generate";

const EMPTY_MIGRATIONS = `import type { SqlMigration } from '@substrat-run/kernel';

export const appMigrations: SqlMigration[] = [];
`;

const ENTRY = {
  version: "0001",
  slug: "add-app_notes",
  sql: "CREATE TABLE app_notes (\n  id TEXT PRIMARY KEY NOT NULL\n);",
};

describe("scriptError", () => {
  it("keeps the thrown error's own line, not the stack", () => {
    const stderr = [
      "file:///x/emit-sql.js:60",
      "        throw new Error(`emit-sql: ...`);",
      "",
      "Error: emit-sql: task.done is z.boolean(), which stores as INTEGER",
      "    at columnFor (file:///x/emit-sql.js:60:15)",
      "",
      "Node.js v24.13.1",
    ].join("\n");
    expect(scriptError(stderr)).toBe(
      "emit-sql: task.done is z.boolean(), which stores as INTEGER",
    );
  });

  it("falls back to the output's tail", () => {
    expect(scriptError("  something odd\n")).toBe("something odd");
  });
});

describe("appendMigration", () => {
  it("appends to an empty journal", () => {
    expect(appendMigration(EMPTY_MIGRATIONS, ENTRY)).toBe(
      `import type { SqlMigration } from '@substrat-run/kernel';

export const appMigrations: SqlMigration[] = [
  {
    version: "0001-add-app_notes",
    sql: \`CREATE TABLE app_notes (
  id TEXT PRIMARY KEY NOT NULL
);\`,
  },
];
`,
    );
  });

  it("appends after the entries already there", () => {
    const once = appendMigration(EMPTY_MIGRATIONS, ENTRY)!;
    const twice = appendMigration(once, {
      version: "0002",
      slug: "add-app_tags",
      sql: "CREATE TABLE app_tags (id TEXT);",
    })!;
    expect(twice.indexOf("0001-add-app_notes")).toBeLessThan(
      twice.indexOf("0002-add-app_tags"),
    );
    expect(twice.trimEnd().endsWith("},\n];")).toBe(true);
  });

  it("adds the comma an entry written without one needs", () => {
    const source = `export const appMigrations = [\n  { version: '0001-a', sql: 'x' }\n];\n`;
    expect(appendMigration(source, ENTRY)).toContain(
      "{ version: '0001-a', sql: 'x' },\n  {",
    );
  });

  it("escapes what a template literal would interpret", () => {
    const out = appendMigration(EMPTY_MIGRATIONS, {
      ...ENTRY,
      sql: "SELECT `a`, '${b}' \\ c",
    })!;
    expect(out).toContain("sql: `SELECT \\`a\\`, '\\${b}' \\\\ c`,");
  });

  it("is null for a file that isn't the starter's journal", () => {
    expect(appendMigration("export const other = [];\n", ENTRY)).toBeNull();
  });
});

describe("generateFromApprovedDesign", () => {
  let appPath: string;
  const git = async (...args: string[]) =>
    (
      await exec(
        ["-c", "user.name=Test", "-c", "user.email=t@example.test", ...args],
        appPath,
      )
    ).stdout.trim();

  beforeEach(async () => {
    mocks.spawnStreaming.mockReset();
    mocks.runSubstratCli.mockReset();
    appPath = await mkdtemp(path.join(os.tmpdir(), "dyad-substrat-generate-"));
    await mkdir(path.join(appPath, "src"), { recursive: true });
    for (const pkg of ["cli/dist/push.js", "model-emit/dist/index.js"]) {
      const file = path.join(appPath, "node_modules/@substrat-run", pkg);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, "");
    }
    await writeFile(path.join(appPath, ".gitignore"), "node_modules/\n");
    await writeFile(
      path.join(appPath, "package.json"),
      JSON.stringify({
        name: "crm",
        substrat: { entry: { operations: ["appOperations"] } },
      }),
    );
    await writeFile(path.join(appPath, "src/migrations.ts"), EMPTY_MIGRATIONS);
    await git("init", "-q");
    await git("add", "-A");
    await git("commit", "-qm", "base");
  });
  afterEach(async () => {
    await rm(appPath, { recursive: true, force: true });
  });

  it("writes the migration, entry and client, and commits them", async () => {
    mocks.spawnStreaming.mockResolvedValue({
      code: 0,
      stdout: JSON.stringify({ kind: "append", entry: ENTRY }),
      stderr: "",
    });
    mocks.runSubstratCli.mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    const result = await generateFromApprovedDesign({ appPath });

    expect(result.problems).toEqual([]);
    expect(result.generated).toHaveLength(3);
    expect(
      await readFile(path.join(appPath, "src/migrations.ts"), "utf8"),
    ).toContain('version: "0001-add-app_notes"');
    expect(
      mocks.runSubstratCli.mock.calls.map(([options]) => options.args),
    ).toEqual([["entry"], ["client"]]);
    const pkg = JSON.parse(
      await readFile(path.join(appPath, "package.json"), "utf8"),
    );
    expect(pkg.substrat.client.out).toBe("app/src/api.generated.ts");
    expect(await git("log", "-1", "--format=%s")).toBe(
      "Generate the migration, worker entry, API client and screens",
    );
    expect(await git("status", "--porcelain")).toBe("");
  });

  it("writes working screens in an app from the starter", async () => {
    await mkdir(path.join(appPath, "app/src"), { recursive: true });
    await writeFile(path.join(appPath, "app/src/screens.tsx"), "");
    const model = {
      entities: { note: { fields: null, stamps: {} } },
      operations: [
        {
          name: "app/list-notes",
          method: "listNotes",
          derive: "list",
          entity: "note",
          input: null,
        },
      ],
    };
    mocks.spawnStreaming
      .mockResolvedValueOnce({
        code: 0,
        stdout: JSON.stringify({ kind: "up-to-date" }),
        stderr: "",
      })
      .mockResolvedValueOnce({
        code: 0,
        stdout: JSON.stringify(model),
        stderr: "",
      });
    mocks.runSubstratCli.mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    const result = await generateFromApprovedDesign({ appPath });

    expect(result.problems).toEqual([]);
    expect(result.generated.at(-1)).toContain("working screens for Notes");
    expect(
      await readFile(
        path.join(appPath, "app/src/screens.generated.tsx"),
        "utf8",
      ),
    ).toContain("list: () => api.listNotes(),");
    expect(
      await readFile(path.join(appPath, "app/src/crud.tsx"), "utf8"),
    ).toContain("export function EntityScreens");
  });

  it("reports what it couldn't do instead of throwing", async () => {
    mocks.spawnStreaming.mockResolvedValue({
      code: 0,
      stdout: JSON.stringify({ kind: "refused", reasons: ["a rename"] }),
      stderr: "",
    });
    mocks.runSubstratCli
      .mockResolvedValueOnce({ code: 0, stdout: "", stderr: "" })
      .mockResolvedValueOnce({
        code: 2,
        stdout: "",
        stderr: "no operation declares an `http` binding",
      });

    const result = await generateFromApprovedDesign({ appPath });

    expect(result.generated).toEqual([
      "the worker entry, `src/worker.generated.ts`",
    ]);
    expect(result.problems).toEqual([
      expect.stringContaining("a rename"),
      expect.stringContaining("no operation declares an `http` binding"),
    ]);
  });

  it("leaves an app that isn't the starter's without a client", async () => {
    await writeFile(
      path.join(appPath, "package.json"),
      JSON.stringify({ substrat: { entry: { operations: ["shopOps"] } } }),
    );
    mocks.spawnStreaming.mockResolvedValue({
      code: 0,
      stdout: JSON.stringify({ kind: "up-to-date" }),
      stderr: "",
    });
    mocks.runSubstratCli.mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    const result = await generateFromApprovedDesign({ appPath });

    expect(
      mocks.runSubstratCli.mock.calls.map(([options]) => options.args),
    ).toEqual([["entry"]]);
    expect(result.problems).toEqual([]);
  });
});
