import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import log from "electron-log";
import { gitAddAll, gitCommit, execGit } from "@/ipc/utils/git_utils";
import { spawnStreaming } from "@/ipc/utils/spawn_streaming";
import { getSubstratCliEnv, runSubstratCli } from "./cli";
import {
  DESCRIBE_MODEL_SCRIPT,
  renderGeneratedScreens,
  screensOf,
  type ModelDescription,
} from "./screens";
import {
  SUBSTRAT_STARTER_CLIENT_CONFIG,
  SUBSTRAT_STARTER_FILES,
  isSubstratStarterProject,
} from "./starter";

const logger = log.scope("substrat_generate");

const SCRIPT_TIMEOUT_MS = 2 * 60_000;
const OUTPUT_CHARS = 2_000;
const MIGRATIONS_FILE = "src/migrations.ts";
const ENTITIES_EXPORT = "appEntities";
const MIGRATIONS_EXPORT = "appMigrations";

/**
 * Plans the next migration the way the platform does: the model's entities and
 * the migrations already written, loaded by the CLI's own bundler, handed to
 * `planMigration`. Prints the plan as JSON.
 */
const PLAN_MIGRATION_SCRIPT = `
const [pushUrl, emitUrl, entitiesExport, migrationsExport] = process.argv.slice(-4);
const { importBundledAsData } = await import(pushUrl);
const { planMigration } = await import(emitUrl);
const load = (stem, rel) => importBundledAsData(process.cwd(), stem, "export * from " + JSON.stringify("./" + rel) + ";\\n");
const entities = (await load("dyad-entities", "src/entities.ts"))[entitiesExport];
const migrations = (await load("dyad-migrations", "src/migrations.ts"))[migrationsExport];
if (!entities) throw new Error("src/entities.ts exports no " + entitiesExport);
if (!Array.isArray(migrations)) throw new Error("src/migrations.ts exports no " + migrationsExport + " array");
const entries = migrations.map((m) => {
  const dash = m.version.indexOf("-");
  return dash < 0
    ? { version: m.version, slug: "", sql: m.sql }
    : { version: m.version.slice(0, dash), slug: m.version.slice(dash + 1), sql: m.sql };
});
process.stdout.write(JSON.stringify(planMigration(entities, { entries })));
`;

export type MigrationPlan =
  | { kind: "up-to-date" }
  | { kind: "append"; entry: { version: string; slug: string; sql: string } }
  | { kind: "refused"; reasons: string[] };

export interface SubstratGenerateResult {
  /** What Dyad wrote, for the agent: one line each. */
  generated: string[];
  /** What it couldn't, with the reason, for the agent to finish by hand. */
  problems: string[];
}

function templateLiteral(text: string): string {
  return `\`${text.replace(/[\\`]/g, "\\$&").replace(/\$\{/g, "\\${")}\``;
}

/**
 * `src/migrations.ts` with `entry` appended to the `appMigrations` array, or
 * null when the file isn't in the shape the starter writes.
 */
export function appendMigration(
  source: string,
  entry: { version: string; slug: string; sql: string },
): string | null {
  const declaration = source.indexOf(`export const ${MIGRATIONS_EXPORT}`);
  if (declaration < 0) return null;
  const close = source.lastIndexOf("];");
  if (close < declaration) return null;
  let before = source.slice(0, close).trimEnd();
  if (before.endsWith("}")) before += ",";
  const version = entry.slug ? `${entry.version}-${entry.slug}` : entry.version;
  const item = [
    "  {",
    `    version: ${JSON.stringify(version)},`,
    `    sql: ${templateLiteral(entry.sql)},`,
    "  },",
  ].join("\n");
  return `${before}\n${item}\n${source.slice(close)}`;
}

/** The thrown error's own line out of a script's stderr, else its tail. */
export function scriptError(stderr: string): string {
  const thrown = [...stderr.matchAll(/^\w*Error: (.+)$/gm)].pop();
  return thrown ? thrown[1].trim() : stderr.slice(-OUTPUT_CHARS).trim();
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function planMigration(
  appPath: string,
  signal?: AbortSignal,
): Promise<MigrationPlan | { kind: "error"; message: string }> {
  const pushModule = path.join(
    appPath,
    "node_modules/@substrat-run/cli/dist/push.js",
  );
  const emitModule = path.join(
    appPath,
    "node_modules/@substrat-run/model-emit/dist/index.js",
  );
  if (!(await exists(pushModule)) || !(await exists(emitModule))) {
    return {
      kind: "error",
      message:
        "the app's @substrat-run/cli or @substrat-run/model-emit isn't installed",
    };
  }
  const result = await spawnStreaming({
    command: "node",
    args: [
      "--input-type=module",
      "-e",
      PLAN_MIGRATION_SCRIPT,
      pathToFileURL(pushModule).href,
      pathToFileURL(emitModule).href,
      ENTITIES_EXPORT,
      MIGRATIONS_EXPORT,
    ],
    cwd: appPath,
    env: getSubstratCliEnv(),
    signal,
    timeoutMs: SCRIPT_TIMEOUT_MS,
  });
  if (result.code !== 0) {
    return { kind: "error", message: scriptError(result.stderr) };
  }
  try {
    return JSON.parse(result.stdout) as MigrationPlan;
  } catch {
    return {
      kind: "error",
      message: `unreadable plan: ${result.stdout.slice(0, OUTPUT_CHARS)}`,
    };
  }
}

async function generateMigration(
  appPath: string,
  result: SubstratGenerateResult,
  signal?: AbortSignal,
): Promise<void> {
  const plan = await planMigration(appPath, signal);
  if (plan.kind === "up-to-date") return;
  if (plan.kind === "error") {
    result.problems.push(
      `Dyad couldn't plan the database migration (${plan.message}). Add the migration to \`${MIGRATIONS_FILE}\` yourself.`,
    );
    return;
  }
  if (plan.kind === "refused") {
    result.problems.push(
      `The model's change can't be migrated automatically: ${plan.reasons.join("; ")}. Write that migration in \`${MIGRATIONS_FILE}\` yourself.`,
    );
    return;
  }
  const file = path.join(appPath, MIGRATIONS_FILE);
  const source = await fs.readFile(file, "utf8").catch(() => null);
  const next = source === null ? null : appendMigration(source, plan.entry);
  const version = `${plan.entry.version}-${plan.entry.slug}`;
  if (next === null) {
    result.problems.push(
      `Dyad couldn't add migration \`${version}\` to \`${MIGRATIONS_FILE}\`; add it to \`${MIGRATIONS_EXPORT}\` yourself:\n\n\`\`\`sql\n${plan.entry.sql}\n\`\`\``,
    );
    return;
  }
  await fs.writeFile(file, next);
  result.generated.push(
    `migration \`${version}\` in \`${MIGRATIONS_FILE}\`, from the model`,
  );
}

async function runStep(
  appPath: string,
  args: string[],
  signal?: AbortSignal,
): Promise<{ ok: boolean; output: string }> {
  const run = await runSubstratCli({ appPath, args, signal });
  const output = [run.stdout, run.stderr]
    .filter(Boolean)
    .join("\n")
    .trim()
    .slice(-OUTPUT_CHARS);
  return { ok: run.code === 0, output };
}

/** The starter names its client config after its exports; add it once. */
async function ensureClientConfig(appPath: string): Promise<boolean> {
  const pkgPath = path.join(appPath, "package.json");
  const pkg = JSON.parse(await fs.readFile(pkgPath, "utf8")) as {
    substrat?: { client?: unknown; entry?: { operations?: unknown } };
  };
  if (!pkg.substrat) return false;
  if (pkg.substrat.client) return true;
  const operations = pkg.substrat.entry?.operations;
  if (!Array.isArray(operations) || !operations.includes("appOperations")) {
    return false;
  }
  pkg.substrat.client = SUBSTRAT_STARTER_CLIENT_CONFIG;
  await fs.writeFile(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
  return true;
}

const SCREENS_FILE = "app/src/screens.generated.tsx";
const CRUD_FILE = "app/src/crud.tsx";

/** Reads the model's entities and operations as `screensOf` needs them. */
export async function describeModel(
  appPath: string,
  signal?: AbortSignal,
): Promise<ModelDescription | { error: string }> {
  const pushModule = path.join(
    appPath,
    "node_modules/@substrat-run/cli/dist/push.js",
  );
  const emitModule = path.join(
    appPath,
    "node_modules/@substrat-run/model-emit/dist/index.js",
  );
  const pkg = JSON.parse(
    await fs.readFile(path.join(appPath, "package.json"), "utf8"),
  ) as {
    substrat?: { client?: { entities?: unknown; operations?: unknown } };
  };
  const client = pkg.substrat?.client;
  const entities =
    typeof client?.entities === "string" ? client.entities : "appEntities";
  const operations = Array.isArray(client?.operations)
    ? client.operations
    : typeof client?.operations === "string"
      ? [client.operations]
      : ["appOperations"];
  const run = await spawnStreaming({
    command: "node",
    args: [
      "--input-type=module",
      "-e",
      DESCRIBE_MODEL_SCRIPT,
      pathToFileURL(pushModule).href,
      pathToFileURL(emitModule).href,
      entities,
      JSON.stringify(operations),
    ],
    cwd: appPath,
    env: getSubstratCliEnv(),
    signal,
    timeoutMs: SCRIPT_TIMEOUT_MS,
  });
  if (run.code !== 0) {
    return { error: run.stderr.slice(-OUTPUT_CHARS).trim() };
  }
  try {
    return JSON.parse(run.stdout) as ModelDescription;
  } catch {
    return { error: `unreadable output: ${run.stdout.slice(0, OUTPUT_CHARS)}` };
  }
}

/**
 * A screen for each entity with a derived list, so the app has a working page
 * the moment its design is approved, before the agent writes anything.
 */
async function generateScreens(
  appPath: string,
  result: SubstratGenerateResult,
  signal?: AbortSignal,
): Promise<void> {
  const model = await describeModel(appPath, signal);
  if ("error" in model) {
    result.problems.push(
      `Dyad couldn't read the model to generate the screens (${model.error}). Build them in \`app/src/screens.tsx\`.`,
    );
    return;
  }
  const screens = screensOf(model);
  const crud = path.join(appPath, CRUD_FILE);
  if (!(await exists(crud))) {
    await fs.writeFile(crud, SUBSTRAT_STARTER_FILES[CRUD_FILE]);
  }
  await fs.writeFile(
    path.join(appPath, SCREENS_FILE),
    renderGeneratedScreens(screens),
  );
  if (screens.length > 0) {
    result.generated.push(
      `working screens for ${screens
        .map((s) => s.title)
        .join(
          ", ",
        )} (list, add, change, delete as the model derives them), in \`${SCREENS_FILE}\`, shown by \`app/src/screens.tsx\``,
    );
  }
}

/**
 * Everything an approved design determines and nobody needs to write: the
 * database migration, the worker entry, the screens' typed API client and,
 * in an app from Dyad's starter, working screens for the model.
 * Committed together, after the approval's own commit. A step that fails is
 * reported, not thrown: the approval stands, and the agent finishes the step.
 */
export async function generateFromApprovedDesign({
  appPath,
  signal,
}: {
  appPath: string;
  signal?: AbortSignal;
}): Promise<SubstratGenerateResult> {
  const result: SubstratGenerateResult = { generated: [], problems: [] };

  await generateMigration(appPath, result, signal);

  const entry = await runStep(appPath, ["entry"], signal);
  if (entry.ok) {
    result.generated.push("the worker entry, `src/worker.generated.ts`");
  } else {
    result.problems.push(
      `\`substrat entry\` failed, so the app won't start until it passes:\n\n${entry.output}`,
    );
  }

  if (await ensureClientConfig(appPath)) {
    const client = await runStep(appPath, ["client"], signal);
    if (client.ok) {
      result.generated.push(
        "the typed API client, `app/src/api.generated.ts` (`createClient()`)",
      );
      if (await isSubstratStarterProject(appPath)) {
        await generateScreens(appPath, result, signal);
      }
    } else {
      result.problems.push(
        `\`substrat client\` failed, so the screens have no API client yet:\n\n${client.output}`,
      );
    }
  }

  await gitAddAll({ path: appPath });
  const status = await execGit(["status", "--porcelain"], appPath);
  if (status.exitCode === 0 && status.stdout.trim()) {
    await gitCommit({
      path: appPath,
      message: "Generate the migration, worker entry, API client and screens",
    });
  }
  logger.info(
    `Generated from the approved design in ${appPath}: ${result.generated.length} done, ${result.problems.length} problem(s)`,
  );
  return result;
}
