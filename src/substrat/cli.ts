import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import log from "electron-log";
import { DyadError, DyadErrorKind } from "@/errors/dyad_error";
import { withLock } from "@/ipc/utils/lock_utils";
import {
  PNPM_INSTALL_POLICY_ARGS,
  getPackageManagerCommandEnv,
} from "@/ipc/utils/socket_firewall";
import {
  spawnStreaming,
  type SpawnStreamingResult,
} from "@/ipc/utils/spawn_streaming";
import { SUBSTRAT_APPROVED_REF } from "./refs";
import { ensureSubstratApprovedRef } from "./scaffold";
import {
  assertSubstratNodeVersion,
  ensureSubstratPnpmWorkspace,
} from "./runtime";

const logger = log.scope("substrat_cli");

const CLI_PACKAGE = "@substrat-run/cli";
const CLI_TIMEOUT_MS = 2 * 60_000;
const INSTALL_TIMEOUT_MS = 5 * 60_000;
const OUTPUT_TAIL_CHARS = 4_000;
const FULL_ERROR_CHARS = 8_000;

/**
 * The environment the project's own CLI runs in: Dyad's package-manager env,
 * past the project's `packageManager` pin like the dev server (see
 * `getSubstratDevEnv`).
 */
export function getSubstratCliEnv(): NodeJS.ProcessEnv {
  return { ...getPackageManagerCommandEnv(), pnpm_config_pm_on_fail: "ignore" };
}

/**
 * The project's own `substrat` CLI script, from its installed
 * `@substrat-run/cli` (a devDependency the scaffold pins). Run with `node`
 * rather than through the `.bin` shim, so it works the same on Windows.
 */
export async function resolveSubstratCliScript(
  appPath: string,
): Promise<string | null> {
  const packageDir = path.join(appPath, "node_modules", CLI_PACKAGE);
  try {
    const pkg = JSON.parse(
      await fs.readFile(path.join(packageDir, "package.json"), "utf8"),
    ) as { bin?: string | Record<string, string> };
    const bin =
      typeof pkg.bin === "string" ? pkg.bin : (pkg.bin?.substrat ?? null);
    return bin ? path.join(packageDir, bin) : null;
  } catch {
    return null;
  }
}

/**
 * Install the app's dependencies when its CLI isn't there yet: a design-phase
 * app has never been started, so nothing ran `pnpm install` for it.
 */
export async function ensureSubstratDependencies(
  appPath: string,
  signal?: AbortSignal,
): Promise<string> {
  return withLock(`substrat-install:${appPath}`, async () => {
    const existing = await resolveSubstratCliScript(appPath);
    if (existing) return existing;

    logger.info(`Installing dependencies for the Substrat CLI in ${appPath}`);
    await ensureSubstratPnpmWorkspace(appPath);
    const result = await spawnStreaming({
      command: "pnpm",
      args: [...PNPM_INSTALL_POLICY_ARGS, "install"],
      cwd: appPath,
      env: getSubstratCliEnv(),
      signal,
      timeoutMs: INSTALL_TIMEOUT_MS,
    });
    if (result.aborted) {
      throw new DyadError(
        "Installing the app's dependencies was cancelled.",
        DyadErrorKind.UserCancelled,
      );
    }
    const script = await resolveSubstratCliScript(appPath);
    if (result.code !== 0 || !script) {
      throw new DyadError(
        `Couldn't install the app's dependencies, which the Substrat CLI comes with${
          result.timedOut ? " (timed out)" : ""
        }. ${tail(result)}`.trim(),
        DyadErrorKind.External,
      );
    }
    return script;
  });
}

function tail(result: SpawnStreamingResult): string {
  const output = [result.stdout, result.stderr].filter(Boolean).join("\n");
  return stripNodeWarnings(output).slice(-OUTPUT_TAIL_CHARS).trim();
}

/** Node prints these for its built-in SQLite; they are noise to a reader. */
function stripNodeWarnings(output: string): string {
  return output
    .split("\n")
    .filter(
      (line) =>
        !/ExperimentalWarning: SQLite|Use `node --trace-warnings/.test(line),
    )
    .join("\n");
}

/** Run the project's `substrat` CLI with `args`, installing it first if needed. */
export async function runSubstratCli({
  appPath,
  args,
  signal,
  timeoutMs = CLI_TIMEOUT_MS,
}: {
  appPath: string;
  args: string[];
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<SpawnStreamingResult> {
  const env = getSubstratCliEnv();
  await assertSubstratNodeVersion({ cwd: appPath, env });
  const script = await ensureSubstratDependencies(appPath, signal);
  const result = await spawnStreaming({
    command: "node",
    args: [script, ...args],
    cwd: appPath,
    env,
    signal,
    timeoutMs,
  });
  if (result.aborted) {
    throw new DyadError(
      `\`substrat ${args.join(" ")}\` was cancelled.`,
      DyadErrorKind.UserCancelled,
    );
  }
  return {
    ...result,
    stdout: stripNodeWarnings(result.stdout),
    stderr: stripNodeWarnings(result.stderr),
  };
}

/** `substrat surface`'s refusal of a module that throws while it loads. */
const UNIMPORTABLE_MODULE = /(\S+) could not be imported — /;
/** A path inside the project, as the CLI names it: no `..`, nothing absolute. */
const PROJECT_RELATIVE_PATH = /^(?!.*\.\.)[\w@-][\w@./-]*$/;

/**
 * Loads a project module the way the CLI does — bundled by the CLI's own
 * `importBundledAsData` and imported — and prints why it throws.
 */
const DIAGNOSE_IMPORT_SCRIPT = `
const [pushUrl, rel] = process.argv.slice(-2);
const { importBundledAsData } = await import(pushUrl);
try {
  await importBundledAsData(process.cwd(), "dyad-diagnose", "export * from " + JSON.stringify("./" + rel) + ";\\n");
} catch (e) {
  process.stdout.write(e instanceof Error ? e.message : String(e));
}
`;

/**
 * Why a project module won't load, in full. `substrat surface` keeps only the
 * first line of the error, which drops the numbered problems and the remedies
 * the model's checks print for an agent; without them the agent guesses. Null
 * when it can't tell (an older CLI, or the module loads after all).
 */
async function fullImportError({
  appPath,
  cliOutput,
  signal,
}: {
  appPath: string;
  cliOutput: string;
  signal?: AbortSignal;
}): Promise<string | null> {
  const rel = UNIMPORTABLE_MODULE.exec(cliOutput)?.[1];
  if (!rel || !PROJECT_RELATIVE_PATH.test(rel)) return null;
  const pushModule = path.join(
    appPath,
    "node_modules",
    CLI_PACKAGE,
    "dist",
    "push.js",
  );
  try {
    await fs.access(pushModule);
  } catch {
    return null;
  }
  const result = await spawnStreaming({
    command: "node",
    args: [
      "--input-type=module",
      "-e",
      DIAGNOSE_IMPORT_SCRIPT,
      pathToFileURL(pushModule).href,
      rel,
    ],
    cwd: appPath,
    env: getSubstratCliEnv(),
    signal,
    timeoutMs: CLI_TIMEOUT_MS,
  });
  const message = result.stdout.trim();
  return result.code === 0 && message.includes("\n")
    ? message.slice(0, FULL_ERROR_CHARS)
    : null;
}

/** A failed step's output, with the full reason when the CLI cut it short. */
async function failureOutput({
  appPath,
  result,
  signal,
}: {
  appPath: string;
  result: SpawnStreamingResult;
  signal?: AbortSignal;
}): Promise<string> {
  const output = tail(result);
  let full: string | null = null;
  try {
    full = await fullImportError({ appPath, cliOutput: output, signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    logger.warn("Couldn't load the failing module for its full error", error);
  }
  return full
    ? `${output}\n\nThe full error (the CLI shows only its first line):\n\n${full}`
    : output;
}

/**
 * `substrat surface` refuses a model with no entities ("exports 0 emitted
 * models"), which is where every app Dyad's starter creates begins.
 */
function isEmptyModel(result: SpawnStreamingResult): boolean {
  return /\bexports 0 emitted models\b/.test(
    `${result.stdout}\n${result.stderr}`,
  );
}

/** What `substrat plan --json` answers, as far as Dyad reads it. */
interface PlanJson {
  digest?: unknown;
  impact?: { bump?: unknown };
  entry?: unknown;
}

export type SubstratPlanResult =
  | {
      ok: true;
      /** The concept delta as `substrat plan` renders it for a person. */
      markdown: string;
      digest: string;
      /** patch / minor / major / none, from Substrat's changeset classifier. */
      bump: string;
      /** False when the model is what was last approved: nothing to approve. */
      approvable: boolean;
    }
  | {
      ok: false;
      /** The step that failed, e.g. `substrat surface`. */
      step: string;
      output: string;
    };

/**
 * Bring the generated artifacts up to date with the model and show the
 * concept delta against the last approved design: `surface` (model.json,
 * PERMISSIONS.md) → `concept sync` (the generated regions of
 * spec/concept.md) → `plan --base refs/substrat/approved`.
 *
 * A failing step is returned, not thrown: it is usually the model not
 * compiling, which the agent has to read and fix.
 */
export async function runSubstratDesignCheck({
  appPath,
  signal,
}: {
  appPath: string;
  signal?: AbortSignal;
}): Promise<SubstratPlanResult> {
  const steps: string[][] = [["surface"], ["concept", "sync"]];
  for (const args of steps) {
    const result = await runSubstratCli({ appPath, args, signal });
    if (result.code !== 0 && args[0] === "surface" && isEmptyModel(result)) {
      // A new app has no entities yet; there is nothing to emit, and the
      // starter's checked-in artifacts already describe the empty model.
      continue;
    }
    if (result.code !== 0) {
      return {
        ok: false,
        step: `substrat ${args.join(" ")}`,
        output: await failureOutput({ appPath, result, signal }),
      };
    }
  }

  await ensureSubstratApprovedRef(appPath);
  const planArgs = ["plan", "--base", SUBSTRAT_APPROVED_REF];
  const json = await runSubstratCli({
    appPath,
    args: [...planArgs, "--json"],
    signal,
  });
  if (json.code !== 0) {
    return {
      ok: false,
      step: `substrat ${planArgs.join(" ")}`,
      output: tail(json),
    };
  }
  let parsed: PlanJson;
  try {
    parsed = JSON.parse(json.stdout) as PlanJson;
  } catch {
    return {
      ok: false,
      step: `substrat ${planArgs.join(" ")} --json`,
      output: `Unreadable output: ${json.stdout.slice(0, OUTPUT_TAIL_CHARS)}`,
    };
  }
  const markdown = await runSubstratCli({ appPath, args: planArgs, signal });
  if (markdown.code !== 0) {
    return {
      ok: false,
      step: `substrat ${planArgs.join(" ")}`,
      output: tail(markdown),
    };
  }
  return {
    ok: true,
    markdown: markdown.stdout.trim(),
    digest: typeof parsed.digest === "string" ? parsed.digest : "",
    bump: typeof parsed.impact?.bump === "string" ? parsed.impact.bump : "none",
    approvable: parsed.entry !== null && parsed.entry !== undefined,
  };
}
