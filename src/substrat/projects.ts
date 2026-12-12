import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import log from "electron-log";
import { DyadError, DyadErrorKind } from "@/errors/dyad_error";
import type { GitRemoteAuth } from "@/ipc/git_types";
import {
  GITHUB_REPO,
  SUBSTRAT_SLUG,
  type SubstratProject,
  type SubstratProjectList,
  type SubstratProjectWorkspace,
} from "@/ipc/types/substrat";
import { execGit, gitClone } from "@/ipc/utils/git_utils";
import { spawnStreaming } from "@/ipc/utils/spawn_streaming";
import {
  getSubstratCliEnv,
  resolveSubstratCliScript,
  runSubstratCli,
} from "./cli";
import { parseLoginList, parseWhoami, readPin } from "./publish";
import { isSubstratProject } from "./scaffold";

const logger = log.scope("substrat_projects");

/** For when no Dyad app has the CLI installed yet. */
const CLI_PACKAGE = "@substrat-run/cli@latest";
const NPM_EXEC_TIMEOUT_MS = 3 * 60_000;
const LOGIN_TIMEOUT_MS = 5 * 60_000;
const ERROR_TAIL_CHARS = 1_500;

export interface SubstratCliOutput {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs `substrat <args>`, wherever the CLI came from. */
export type SubstratCliRunner = (
  args: string[],
  options?: { timeoutMs?: number },
) => Promise<SubstratCliOutput>;

/**
 * A `substrat` CLI to ask the account about: the one installed in a Dyad
 * Substrat app (the sign-in is the user's, not the app's), or the latest
 * from npm when none has it yet.
 */
export async function findSubstratCliRunner(
  appPaths: string[],
  signal?: AbortSignal,
): Promise<SubstratCliRunner> {
  for (const appPath of appPaths) {
    if (await resolveSubstratCliScript(appPath)) {
      return (args, options) =>
        runSubstratCli({
          appPath,
          args,
          signal,
          timeoutMs: options?.timeoutMs,
        });
    }
  }
  return async (args, options) => {
    const cwd = path.join(os.tmpdir(), "dyad-substrat-cli");
    await fs.mkdir(cwd, { recursive: true });
    let result;
    try {
      result = await spawnStreaming({
        command: "npm",
        args: [
          "exec",
          "--yes",
          `--package=${CLI_PACKAGE}`,
          "--",
          "substrat",
          ...args,
        ],
        cwd,
        env: getSubstratCliEnv(),
        signal,
        timeoutMs: options?.timeoutMs ?? NPM_EXEC_TIMEOUT_MS,
      });
    } catch (error) {
      throw new DyadError(
        `Couldn't run npm to get the Substrat CLI. Make sure Node.js is installed. (${
          error instanceof Error ? error.message : String(error)
        })`,
        DyadErrorKind.External,
        { cause: error },
      );
    }
    if (result.aborted) {
      throw new DyadError(
        `\`substrat ${args.join(" ")}\` was cancelled.`,
        DyadErrorKind.UserCancelled,
      );
    }
    return result;
  };
}

function outputOf(result: SubstratCliOutput): string {
  return [result.stdout, result.stderr]
    .filter(Boolean)
    .join("\n")
    .trim()
    .slice(-ERROR_TAIL_CHARS);
}

/** The JSON array a command printed, ignoring any log lines before it. */
export function parseJsonArray(output: string): unknown[] | null {
  const start = output.indexOf("[");
  const end = output.lastIndexOf("]");
  if (start < 0 || end < start) return null;
  try {
    const parsed = JSON.parse(output.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

interface DeploymentVersion {
  id?: unknown;
  version?: unknown;
  createdAt?: unknown;
  origin?: { gitRepo?: unknown } | null;
}

interface DeploymentEntry {
  slug?: unknown;
  name?: unknown;
  versions?: unknown;
  channels?: unknown;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Newest first; a version without a date sorts last. */
function byNewest(a: DeploymentVersion, b: DeploymentVersion): number {
  return (text(b.createdAt) ?? "").localeCompare(text(a.createdAt) ?? "");
}

/**
 * `substrat dashboard deployments --tenant <workspace>`: the apps the
 * workspace publishes, each with its versions and channels.
 */
export function parseDeployments(
  output: string,
  workspace: string,
): Omit<SubstratProject, "dyadAppId">[] | null {
  const entries = parseJsonArray(output);
  if (!entries) return null;
  const projects: Omit<SubstratProject, "dyadAppId">[] = [];
  for (const raw of entries) {
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as DeploymentEntry;
    const fullSlug = text(entry.slug);
    if (!fullSlug) continue;
    const owner = fullSlug.includes("/")
      ? fullSlug.slice(0, fullSlug.lastIndexOf("/"))
      : workspace;
    const slug = fullSlug.slice(fullSlug.lastIndexOf("/") + 1);
    if (owner !== workspace || !SUBSTRAT_SLUG.test(slug)) continue;

    const versions = (Array.isArray(entry.versions) ? entry.versions : [])
      .filter((v): v is DeploymentVersion => !!v && typeof v === "object")
      .sort(byNewest);
    const newest = versions[0];
    const servingId = Array.isArray(entry.channels)
      ? text(
          (
            entry.channels.find(
              (c) => c && typeof c === "object" && c.channel === "prod",
            ) as { servingVersionId?: unknown } | undefined
          )?.servingVersionId,
        )
      : null;
    const live = servingId
      ? versions.find((v) => text(v.id) === servingId)
      : undefined;
    const gitRepo =
      versions
        .map((v) => text(v.origin?.gitRepo))
        .find((repo): repo is string => !!repo && GITHUB_REPO.test(repo)) ??
      null;

    projects.push({
      workspace,
      slug,
      name: text(entry.name) ?? slug,
      version: text(newest?.version),
      updatedAt: text(newest?.createdAt),
      liveVersion: live && live !== newest ? text(live.version) : null,
      gitRepo,
    });
  }
  return projects.sort((a, b) => a.name.localeCompare(b.name));
}

/** A Dyad app's Substrat identity, from its package.json. */
export interface DyadSubstratApp {
  id: number;
  slug: string | null;
  /** Null until its first publish pins it. */
  workspace: string | null;
}

export async function readDyadSubstratApp(
  id: number,
  appPath: string,
): Promise<DyadSubstratApp | null> {
  try {
    const { slug, workspace } = await readPin(appPath);
    return { id, slug, workspace };
  } catch {
    return null;
  }
}

/**
 * The Dyad app that holds `project`: same slug, pinned to its workspace.
 * An app not published yet has no pin, so a slug match is enough.
 */
export function matchDyadApp(
  project: Pick<SubstratProject, "slug" | "workspace">,
  dyadApps: DyadSubstratApp[],
): number | null {
  const sameSlug = dyadApps.filter((app) => app.slug === project.slug);
  return (
    sameSlug.find((app) => app.workspace === project.workspace)?.id ??
    sameSlug.find((app) => app.workspace === null)?.id ??
    null
  );
}

const SIGNED_OUT: SubstratProjectList = {
  signedIn: false,
  account: null,
  error: null,
  workspaces: [],
};

/** Every app the signed-in account's workspaces have on Substrat. */
export async function listSubstratProjects({
  run,
  dyadApps,
}: {
  run: SubstratCliRunner;
  dyadApps: DyadSubstratApp[];
}): Promise<SubstratProjectList> {
  const list = await run(["login", "--list"]);
  if (!parseLoginList(list.stdout)) return SIGNED_OUT;

  const whoamiResult = await run(["whoami"]);
  const whoami = parseWhoami(whoamiResult.stdout);
  if (whoamiResult.code !== 0 || !whoami) {
    return {
      ...SIGNED_OUT,
      error: outputOf(whoamiResult) || "The Substrat session has expired.",
    };
  }

  const workspaces = await Promise.all(
    whoami.workspaces.map(async (ws): Promise<SubstratProjectWorkspace> => {
      const result = await run(["dashboard", "deployments", "--tenant", ws.id]);
      const projects =
        result.code === 0 ? parseDeployments(result.stdout, ws.id) : null;
      if (!projects) {
        return {
          ...ws,
          error:
            outputOf(result) || "Substrat didn't list this workspace's apps.",
          projects: [],
        };
      }
      return {
        ...ws,
        error: null,
        projects: projects.map((project) => ({
          ...project,
          dyadAppId: matchDyadApp(project, dyadApps),
        })),
      };
    }),
  );
  return { signedIn: true, account: whoami.account, error: null, workspaces };
}

/** `substrat login`: the CLI opens the browser and waits for it. */
export async function signInForProjects(run: SubstratCliRunner): Promise<void> {
  const result = await run(["login"], { timeoutMs: LOGIN_TIMEOUT_MS });
  if (result.code !== 0) {
    throw new DyadError(
      `Signing in to Substrat failed. ${outputOf(result)}`.trim(),
      DyadErrorKind.External,
    );
  }
}

/**
 * Clone `gitRepo` into `appPath` (a folder that doesn't exist yet) and
 * check it holds the Substrat app `slug` at its root. A repository that
 * doesn't — a monorepo, say, or one pinned to another workspace — is
 * removed again, as Dyad keeps one app per folder. Returns the branch checked out.
 */
export async function cloneSubstratProject({
  gitRepo,
  slug,
  workspace,
  appPath,
  auth,
}: {
  gitRepo: string;
  slug: string;
  workspace: string;
  appPath: string;
  auth?: GitRemoteAuth;
}): Promise<{ branch: string | null }> {
  if (!GITHUB_REPO.test(gitRepo)) {
    throw new DyadError(
      `"${gitRepo}" isn't a GitHub repository.`,
      DyadErrorKind.Validation,
    );
  }
  try {
    await fs.access(appPath);
    throw new DyadError(
      `Can't clone into ${appPath}: the folder already exists.`,
      DyadErrorKind.Conflict,
    );
  } catch (error) {
    if (error instanceof DyadError) throw error;
  }

  logger.info(`Cloning Substrat app ${slug} from github.com/${gitRepo}`);
  try {
    await gitClone({
      path: appPath,
      url: `https://github.com/${gitRepo}.git`,
      auth,
      singleBranch: false,
    });
  } catch (error) {
    await fs.rm(appPath, { recursive: true, force: true });
    throw new DyadError(
      `Couldn't clone github.com/${gitRepo}. If the repository is private, connect GitHub in Dyad's settings first. ${
        error instanceof Error ? error.message : String(error)
      }`.trim(),
      DyadErrorKind.External,
      { cause: error },
    );
  }

  const pin = (await isSubstratProject(appPath))
    ? await readPin(appPath).catch(() => null)
    : null;
  const problem = !pin
    ? `github.com/${gitRepo} has no Substrat app at its root, so Dyad can't open it as one app. It may keep "${slug}" in a subfolder.`
    : pin.slug !== slug
      ? `github.com/${gitRepo} holds the Substrat app "${pin.slug}", not "${slug}".`
      : pin.workspace && pin.workspace !== workspace
        ? `github.com/${gitRepo} publishes "${slug}" to the workspace ${pin.workspace}, not ${workspace}.`
        : null;
  if (problem) {
    await fs.rm(appPath, { recursive: true, force: true });
    throw new DyadError(problem, DyadErrorKind.Validation);
  }

  const branch = await execGit(["branch", "--show-current"], appPath);
  return {
    branch:
      branch.exitCode === 0 && branch.stdout.trim()
        ? branch.stdout.trim()
        : null,
  };
}
