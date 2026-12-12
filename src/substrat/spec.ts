import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import log from "electron-log";
import { DyadError, DyadErrorKind } from "@/errors/dyad_error";
import { execGit, gitAddAll, gitCommit } from "@/ipc/utils/git_utils";
import type { SubstratPhase } from "@/shared/templates";
import type {
  SubstratApiOperation,
  SubstratPlan,
  SubstratSpec,
} from "@/ipc/types/substrat";
import { runSubstratCli, runSubstratDesignCheck } from "./cli";
import {
  generateFromApprovedDesign,
  type SubstratGenerateResult,
} from "./generate";
import { SUBSTRAT_APPROVED_REF } from "./refs";
import { setSubstratApprovedRef } from "./scaffold";

const logger = log.scope("substrat_spec");

const HTTP_METHODS = new Set([
  "get",
  "put",
  "post",
  "delete",
  "patch",
  "head",
  "options",
]);

async function readOptional(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

/**
 * `substrat plan` closes with the exact `--approve` command. Approving goes
 * through Dyad, so neither the agent nor the Spec tab shows that line.
 */
export function withoutApproveCommand(markdown: string): string {
  return markdown
    .split("\n")
    .filter((line) => !line.includes("--approve"))
    .join("\n")
    .trim();
}

/** The operations an `openapi.json` declares, in document order. */
export function readOpenApiOperations(
  document: unknown,
): SubstratApiOperation[] {
  const paths = (document as { paths?: unknown })?.paths;
  if (!paths || typeof paths !== "object") return [];
  const operations: SubstratApiOperation[] = [];
  for (const [route, item] of Object.entries(paths)) {
    if (!item || typeof item !== "object") continue;
    for (const [method, operation] of Object.entries(item)) {
      if (!HTTP_METHODS.has(method)) continue;
      const summary = (operation as { summary?: unknown })?.summary;
      operations.push({
        method: method.toUpperCase(),
        path: route,
        summary: typeof summary === "string" ? summary : null,
      });
    }
  }
  return operations;
}

async function readApi(
  appPath: string,
): Promise<SubstratApiOperation[] | null> {
  const raw = await readOptional(path.join(appPath, "openapi.json"));
  if (raw === null) return null;
  try {
    return readOpenApiOperations(JSON.parse(raw));
  } catch (error) {
    logger.warn(`Unreadable openapi.json in ${appPath}: ${error}`);
    return null;
  }
}

/** `substrat model view`, read back from a temporary file. */
async function renderModel(
  appPath: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "dyad-substrat-model-"));
  try {
    const out = path.join(dir, "model.html");
    const result = await runSubstratCli({
      appPath,
      args: ["model", "view", "--out", out],
      signal,
    });
    if (result.code !== 0) {
      logger.warn(`substrat model view failed: ${result.stderr}`);
      return null;
    }
    return await readOptional(out);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

export async function readGitUserName(appPath: string): Promise<string | null> {
  const result = await execGit(["config", "--get", "user.name"], appPath);
  const name = result.exitCode === 0 ? result.stdout.trim() : "";
  return name || null;
}

/**
 * What the Spec tab shows. Regenerates the artifacts first (`substrat
 * surface`, `concept sync`), so the documents and the delta describe the
 * model as it is on disk.
 */
export async function readSubstratSpec({
  appPath,
  phase,
  signal,
}: {
  appPath: string;
  phase: SubstratPhase | null;
  signal?: AbortSignal;
}): Promise<SubstratSpec> {
  const check = await runSubstratDesignCheck({ appPath, signal });
  const plan: SubstratPlan = check.ok
    ? { ...check, markdown: withoutApproveCommand(check.markdown) }
    : check;
  const [concept, permissions, modelHtml, api, defaultApprover] =
    await Promise.all([
      readOptional(path.join(appPath, "spec", "concept.md")),
      readOptional(path.join(appPath, "PERMISSIONS.md")),
      check.ok ? renderModel(appPath, signal) : Promise.resolve(null),
      readApi(appPath),
      readGitUserName(appPath),
    ]);
  return { phase, concept, permissions, modelHtml, api, plan, defaultApprover };
}

/**
 * Record the user's approval of the delta they read: check that the delta
 * still has `digest`, let `substrat plan --approve` write the decisions-log
 * entry, commit it, and move the approved ref to that commit.
 *
 * The caller holds the app's repository and refuses while a chat turn runs.
 */
export async function approveSubstratDesign({
  appPath,
  digest,
  by,
  why,
  signal,
}: {
  appPath: string;
  digest: string;
  by: string;
  why: string;
  signal?: AbortSignal;
}): Promise<{ commitHash: string } & SubstratGenerateResult> {
  const check = await runSubstratDesignCheck({ appPath, signal });
  if (!check.ok) {
    throw new DyadError(
      `The design doesn't check out, so it can't be approved: \`${check.step}\` failed.\n\n${check.output}`,
      DyadErrorKind.Precondition,
    );
  }
  if (!check.approvable) {
    throw new DyadError(
      "There is nothing to approve: the model is what was last approved.",
      DyadErrorKind.Precondition,
    );
  }
  if (check.digest !== digest) {
    throw new DyadError(
      "The design changed after you read it. Read the new delta and approve that one.",
      DyadErrorKind.Conflict,
    );
  }

  const approve = await runSubstratCli({
    appPath,
    args: [
      "plan",
      "--base",
      SUBSTRAT_APPROVED_REF,
      "--approve",
      digest,
      "--by",
      by,
      "--why",
      why,
    ],
    signal,
  });
  if (approve.code !== 0) {
    const output = [approve.stdout, approve.stderr]
      .filter(Boolean)
      .join("\n")
      .trim();
    throw new DyadError(
      `Substrat refused the approval. ${output}`.trim(),
      DyadErrorKind.Conflict,
    );
  }

  await gitAddAll({ path: appPath });
  const commitHash = await gitCommit({
    path: appPath,
    message: `Design approved (${digest})\n\nApproved by ${by}: ${why}`,
  });
  await setSubstratApprovedRef(appPath, commitHash);
  const ref = await execGit(
    ["rev-parse", "--verify", SUBSTRAT_APPROVED_REF],
    appPath,
  );
  if (ref.exitCode !== 0 || ref.stdout.trim() !== commitHash) {
    throw new DyadError(
      "The approval was committed, but Dyad couldn't record it as the approved design.",
      DyadErrorKind.Conflict,
    );
  }

  // The approval stands whatever happens here; what isn't generated, the
  // agent is told to finish.
  let generated: SubstratGenerateResult;
  try {
    generated = await generateFromApprovedDesign({ appPath, signal });
  } catch (error) {
    logger.warn(`Couldn't generate from the approved design: ${error}`);
    generated = {
      generated: [],
      problems: [
        `Dyad couldn't generate the migration, worker entry and API client: ${
          error instanceof Error ? error.message : String(error)
        }`,
      ],
    };
  }
  return { commitHash, ...generated };
}
