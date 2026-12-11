import fs from "node:fs/promises";
import path from "node:path";
import log from "electron-log";
import { DyadError, DyadErrorKind } from "@/errors/dyad_error";
import { spawnStreaming } from "@/ipc/utils/spawn_streaming";
import { getPackageManagerCommandEnv } from "@/ipc/utils/socket_firewall";
import { execGit } from "@/ipc/utils/git_utils";
import { SUBSTRAT_APPROVED_REF } from "./refs";

const logger = log.scope("substrat_scaffold");

/**
 * The generator `npm create substrat` runs. Substrat ships several releases a
 * day and its project's own rules are pinned to the kernel it installs, so the
 * default follows the latest release. `DYAD_SUBSTRAT_CREATE_PACKAGE` overrides
 * it (a version, or a local tarball path for offline tests).
 */
export const DEFAULT_SUBSTRAT_CREATE_PACKAGE = "create-substrat@latest";
const SCAFFOLD_TIMEOUT_MS = 3 * 60_000;
const ERROR_TAIL_CHARS = 1_500;

export function getSubstratCreatePackage(
  env: NodeJS.ProcessEnv = process.env,
): string {
  return (
    env.DYAD_SUBSTRAT_CREATE_PACKAGE?.trim() || DEFAULT_SUBSTRAT_CREATE_PACKAGE
  );
}

/** Arguments for `npm`: run the generator non-interactively into the cwd. */
export function buildSubstratScaffoldArgs(createPackage: string): string[] {
  return [
    "exec",
    "--yes",
    `--package=${createPackage}`,
    "--",
    "create-substrat",
    ".",
  ];
}

/** A Substrat vertical declares a `substrat` block in its package.json. */
export async function isSubstratProject(appPath: string): Promise<boolean> {
  try {
    const raw = await fs.readFile(path.join(appPath, "package.json"), "utf8");
    const pkg = JSON.parse(raw) as { substrat?: unknown };
    return typeof pkg.substrat === "object" && pkg.substrat !== null;
  } catch {
    return false;
  }
}

/**
 * Scaffold a Substrat vertical into `fullAppPath` with `npm create substrat`.
 * The directory must be new or empty; git is initialised by the caller.
 */
export async function scaffoldSubstratApp({
  fullAppPath,
  signal,
}: {
  fullAppPath: string;
  signal?: AbortSignal;
}): Promise<void> {
  await fs.mkdir(fullAppPath, { recursive: true });
  const existing = await fs.readdir(fullAppPath);
  if (existing.length > 0) {
    throw new DyadError(
      `Can't create a Substrat app in ${fullAppPath}: the folder is not empty.`,
      DyadErrorKind.Conflict,
    );
  }

  const createPackage = getSubstratCreatePackage();
  logger.info(
    `Scaffolding Substrat app with ${createPackage} in ${fullAppPath}`,
  );
  let result;
  try {
    result = await spawnStreaming({
      command: "npm",
      args: buildSubstratScaffoldArgs(createPackage),
      cwd: fullAppPath,
      env: getPackageManagerCommandEnv(),
      signal,
      timeoutMs: SCAFFOLD_TIMEOUT_MS,
    });
  } catch (error) {
    throw new DyadError(
      `Couldn't run npm to create the Substrat app. Make sure Node.js is installed. (${
        error instanceof Error ? error.message : String(error)
      })`,
      DyadErrorKind.External,
      { cause: error },
    );
  }

  if (result.aborted) {
    throw new DyadError(
      "Creating the Substrat app was cancelled.",
      DyadErrorKind.UserCancelled,
    );
  }
  if (result.code !== 0 || !(await isSubstratProject(fullAppPath))) {
    const tail = (result.stderr || result.stdout).slice(-ERROR_TAIL_CHARS);
    throw new DyadError(
      `Creating the Substrat app with ${createPackage} failed${
        result.timedOut ? " (timed out)" : ""
      }. It needs network access to npm. ${tail}`.trim(),
      DyadErrorKind.External,
    );
  }
}

export async function setSubstratApprovedRef(
  appPath: string,
  commit: string,
): Promise<void> {
  const result = await execGit(
    ["update-ref", SUBSTRAT_APPROVED_REF, commit],
    appPath,
  );
  if (result.exitCode !== 0) {
    // Only the design gate reads it; the app works without it.
    logger.warn(
      `Couldn't set ${SUBSTRAT_APPROVED_REF} in ${appPath}: ${result.stderr.trim()}`,
    );
  }
}

/**
 * Make sure `refs/substrat/approved` exists, pointing at HEAD when it
 * doesn't: an app imported, or created before Dyad set the ref, starts out
 * with its current model as the approved one.
 */
export async function ensureSubstratApprovedRef(
  appPath: string,
): Promise<void> {
  const existing = await execGit(
    ["rev-parse", "--verify", "--quiet", SUBSTRAT_APPROVED_REF],
    appPath,
  );
  if (existing.exitCode === 0) return;
  const head = await execGit(["rev-parse", "--verify", "HEAD"], appPath);
  if (head.exitCode !== 0) {
    throw new DyadError(
      `This app has no commits yet, so Dyad has no approved design to compare against. ${head.stderr.trim()}`.trim(),
      DyadErrorKind.Precondition,
    );
  }
  await setSubstratApprovedRef(appPath, head.stdout.trim());
}
