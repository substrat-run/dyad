import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import log from "electron-log";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { apps } from "@/db/schema";
import { DyadError, DyadErrorKind } from "@/errors/dyad_error";
import {
  appOperationCoordinator,
  readAppResource,
} from "@/ipc/services/app_operation_coordinator";
import { appRunActorService } from "@/ipc/services/app_run_actor_service";
import { readSettings } from "@/main/settings";
import { queueCloudSandboxSnapshotSync } from "@/ipc/utils/cloud_sandbox_provider";
import { withLock, getFileWriteKey } from "@/ipc/utils/lock_utils";
import {
  SUBSTRAT_DESIGN_FILES,
  generatedRegionViolation,
  isSubstratDesignFile,
  isSubstratDesignPhase,
  normalizeSubstratDesignPath,
} from "@/substrat/design";
import { runSubstratDesignCheck } from "@/substrat/cli";
import {
  continueBuildingAfterTurn,
  substratAutoApprovedPrompt,
} from "@/substrat/continue_building";
import { addMissingCrudOperations } from "@/substrat/crud_operations";
import { planMigration } from "@/substrat/generate";
import { isSubstratStarterProject } from "@/substrat/starter";
import {
  approveSubstratDesign,
  readGitUserName,
  withoutApproveCommand,
} from "@/substrat/spec";
import {
  ToolDefinition,
  AgentContext,
  escapeXmlAttr,
  escapeXmlContent,
} from "./types";
import { prepareAgentFileMutation } from "./agent_file_path";

const logger = log.scope("substrat_design");

const writeSubstratSpecSchema = z.object({
  path: z
    .enum(SUBSTRAT_DESIGN_FILES)
    .describe("The design file to write, relative to the app root"),
  content: z.string().describe("The complete new content of the file"),
  description: z
    .string()
    .optional()
    .describe("Brief description of the change"),
});

export const writeSubstratSpecTool: ToolDefinition<
  z.infer<typeof writeSubstratSpecSchema>
> = {
  name: "write_substrat_spec",
  description: `Write one of this Substrat app's design files while the design is not yet approved: the design document spec/concept.md, or the model's declaration (${SUBSTRAT_DESIGN_FILES.filter(
    (file) => file !== "spec/concept.md",
  ).join(
    ", ",
  )}). Replaces the whole file. Keep the generated regions of spec/concept.md (between <!-- substrat:… --> markers) exactly as they are. Run substrat_plan after changing the model.`,
  inputSchema: writeSubstratSpecSchema,
  defaultConsent: "always",
  modifiesState: true,
  isEnabled: (ctx) => isSubstratDesignPhase(ctx),

  getConsentPreview: (args) => `Write to ${args.path}`,

  buildXml: (args, isComplete) => {
    if (!args.path) return undefined;
    const displayed = (args.content ?? "").slice(0, 64_000);
    let xml = `<dyad-write path="${escapeXmlAttr(args.path)}" description="${escapeXmlAttr(args.description ?? "")}">\n${escapeXmlContent(displayed)}`;
    if (isComplete) {
      xml += "\n</dyad-write>";
    }
    return xml;
  },

  execute: async (args, ctx: AgentContext) => {
    if (!isSubstratDesignFile(args.path)) {
      throw new DyadError(
        `${args.path} isn't a design file. While the design is open, only ${SUBSTRAT_DESIGN_FILES.join(", ")} can change.`,
        DyadErrorKind.Validation,
      );
    }
    const { relativePath, fullPath, inApp } = await prepareAgentFileMutation(
      ctx,
      normalizeSubstratDesignPath(args.path),
      "write",
    );

    await withLock(await getFileWriteKey(fullPath), async () => {
      if (relativePath === "spec/concept.md" && fs.existsSync(fullPath)) {
        const violation = generatedRegionViolation(
          fs.readFileSync(fullPath, "utf8"),
          args.content,
        );
        if (violation) {
          throw new DyadError(violation, DyadErrorKind.Validation);
        }
      }
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, args.content);
      logger.log(`Wrote design file ${fullPath}`);
      if (inApp) {
        queueCloudSandboxSnapshotSync({
          appId: ctx.runtimeAppId ?? ctx.appId,
          changedPaths: [relativePath],
        });
      }
    });

    return `Successfully wrote ${relativePath}`;
  },
};

const substratPlanSchema = z.object({});

/** What Dyad wrote into src/operations.ts before the check, for the agent. */
export function describeCrudOperations({
  added,
  entities,
  notes = [],
  problems,
}: {
  added: string[];
  entities: string[];
  notes?: string[];
  problems: string[];
}): string {
  const lines: string[] = [];
  if (added.length > 0) {
    lines.push(
      `Dyad wrote the derived operations of ${entities.map((e) => `\`${e}\``).join(", ")} into src/operations.ts (${added.join(", ")}). They are part of the delta below. Don't rewrite them; change one only if the user wants something different.`,
    );
  }
  for (const note of notes) {
    lines.push(`${note}.`);
  }
  for (const problem of problems) {
    lines.push(`Dyad couldn't write operations: ${problem}`);
  }
  return lines.join("\n\n");
}

/** What the decisions log says about an approval Dyad made for the user. */
export const SUBSTRAT_AUTO_APPROVAL_REASON =
  "Approved automatically by Dyad: the user has turned on approving Substrat designs automatically.";

/**
 * Whether `substrat_plan` approves an approvable design itself: only in the
 * design phase of an app started from Dyad's starter, in the app's own
 * folder (an isolated workspace's approval would be merged, not made), and
 * while the user hasn't turned the setting off.
 */
export function shouldAutoApproveSubstratDesign({
  ctx,
  starter,
}: {
  ctx: Pick<AgentContext, "appType" | "substratPhase" | "isolatedWorkspace">;
  starter: boolean;
}): boolean {
  return (
    starter &&
    isSubstratDesignPhase(ctx) &&
    !ctx.isolatedWorkspace &&
    readSettings().substratAutoApproveDesign !== false
  );
}

/** The tool result once Dyad has approved the design for the user. */
export function describeAutoApproval({
  digest,
  generated,
  problems,
  restartError,
}: {
  digest: string;
  generated: string[];
  problems: string[];
  restartError?: string;
}): string {
  const parts = [
    `Dyad approved this design automatically (digest ${digest}): the user has turned on approving Substrat designs automatically. The app is now in its build phase.`,
  ];
  if (generated.length > 0) {
    parts.push(
      `Dyad generated, and committed, from the approved design:\n${generated
        .map((line) => `- ${line}`)
        .join("\n")}`,
    );
  }
  if (problems.length > 0) {
    parts.push(
      `Dyad couldn't finish these:\n${problems
        .map((line) => `- ${line}`)
        .join("\n")}`,
    );
  }
  parts.push(
    restartError
      ? `Dyad couldn't restart the app: ${restartError}. The user can restart it from the preview panel.`
      : "Dyad restarted the app, so the preview shows the new screens.",
  );
  parts.push(
    "As soon as this turn ends, Dyad starts a new turn that builds the rest of what the user asked for. Now tell the user, in one or two sentences and in their language, that the design was approved automatically (they can turn that off in Settings) and that you go on building it. Then stop: don't build anything in this turn.",
  );
  return parts.join("\n\n");
}

async function autoApproveSubstratDesign(
  ctx: AgentContext,
  digest: string,
): Promise<string> {
  ctx.onXmlStream(
    '<dyad-status title="Approving the design automatically"></dyad-status>',
  );
  const by = (await readGitUserName(ctx.appPath)) ?? "Dyad";
  const { generated, problems } = await appOperationCoordinator.run(
    {
      appId: ctx.appId,
      operation: "substrat-auto-approve-design",
      resources: [readAppResource("app-path"), "repository"],
      signal: ctx.abortSignal,
      refuseWhenRecording: "approve the design",
    },
    () =>
      approveSubstratDesign({
        appPath: ctx.appPath,
        digest,
        by,
        why: SUBSTRAT_AUTO_APPROVAL_REASON,
        signal: ctx.abortSignal,
      }),
  );
  await db
    .update(apps)
    .set({ substratPhase: "build" })
    .where(eq(apps.id, ctx.appId));
  logger.info(`Approved design ${digest} of app ${ctx.appId} automatically`);

  // The migration and the screens only run after a restart. The approval
  // stands either way.
  let restartError: string | undefined;
  ctx.onXmlStream(
    '<dyad-status title="Design approved; restarting the app"></dyad-status>',
  );
  try {
    await appRunActorService.executeExternalLifecycle({
      appId: ctx.runtimeAppId ?? ctx.appId,
      operation: "restart",
      abortSignal: ctx.abortSignal,
    });
  } catch (error) {
    restartError = error instanceof Error ? error.message : String(error);
    logger.warn(`Restart after approving ${digest} failed: ${restartError}`);
  }
  // This turn keeps its design tools, so it must not approve again; the
  // build happens in the turn Dyad starts once this one ends.
  ctx.substratPhase = "build";
  void continueBuildingAfterTurn({
    chatId: ctx.chatId,
    appId: ctx.appId,
    prompt: substratAutoApprovedPrompt({ digest, generated, problems }),
  });
  const lines = [...generated, ...problems.map((p) => `Not done: ${p}`)];
  ctx.onXmlComplete(
    `<dyad-status title="${escapeXmlAttr(`Design ${digest} approved automatically`)}" state="${problems.length > 0 || restartError ? "error" : "finished"}">\n${escapeXmlContent(lines.join("\n"))}\n</dyad-status>`,
  );
  return describeAutoApproval({ digest, generated, problems, restartError });
}

export const substratPlanTool: ToolDefinition<
  z.infer<typeof substratPlanSchema>
> = {
  name: "substrat_plan",
  description:
    "Bring this Substrat app's generated artifacts up to date with its model (`substrat surface`, then `substrat concept sync`) and show the concept delta against the design the user last approved (`substrat plan`): entities, lifecycles, permissions, the spec-version impact and the proposed decisions-log entry. Run it after every change to the model, and show the user the delta it returns. It never approves anything.",
  inputSchema: substratPlanSchema,
  defaultConsent: "always",
  // surface and concept sync rewrite model.json, PERMISSIONS.md and the
  // generated regions of spec/concept.md.
  modifiesState: true,
  isEnabled: (ctx) => ctx.appType === "substrat",

  getConsentPreview: () => "Show the design delta (substrat plan)",

  buildXml: (_args, isComplete) =>
    isComplete
      ? undefined
      : '<dyad-status title="Checking the design (substrat plan)"></dyad-status>',

  execute: async (_args, ctx: AgentContext) => {
    ctx.onXmlStream(
      '<dyad-status title="Checking the design (substrat plan)"></dyad-status>',
    );
    const crud = await addMissingCrudOperations(ctx.appPath, ctx.abortSignal);
    const crudNote = describeCrudOperations(crud);
    const withCrudNote = (text: string) =>
      crudNote ? `${crudNote}\n\n${text}` : text;

    const result = await runSubstratDesignCheck({
      appPath: ctx.appPath,
      signal: ctx.abortSignal,
    });

    if (!result.ok) {
      const body = `\`${result.step}\` failed:\n\n${result.output}`;
      ctx.onXmlComplete(
        `<dyad-status title="${escapeXmlAttr(`${result.step} failed`)}" state="error">\n${escapeXmlContent(body)}\n</dyad-status>`,
      );
      return withCrudNote(
        `${body}\n\nThis is usually the model not compiling. Fix the model and run substrat_plan again.`,
      );
    }

    // Approval generates the migration: a model it can't migrate would only
    // fail after the user approved it, so say so now.
    const starter = await isSubstratStarterProject(ctx.appPath);
    if (starter) {
      const migration = await planMigration(ctx.appPath, ctx.abortSignal);
      if (migration.kind === "error") {
        const body = `The database migration can't be planned from this model:\n\n${migration.message}`;
        ctx.onXmlComplete(
          `<dyad-status title="Migration can't be planned" state="error">\n${escapeXmlContent(body)}\n</dyad-status>`,
        );
        return withCrudNote(
          `${body}\n\nFix the entities in src/entities.ts and run substrat_plan again. Don't show the user a delta until it passes.`,
        );
      }
    }

    const delta = withoutApproveCommand(result.markdown);
    const title = result.approvable
      ? `Design delta ${result.digest} (${result.bump})`
      : "Nothing to approve";
    ctx.onXmlComplete(
      `<dyad-status title="${escapeXmlAttr(title)}" state="finished">\n${escapeXmlContent(delta)}\n</dyad-status>`,
    );

    if (!result.approvable) {
      return withCrudNote(
        `${delta}\n\nThe model is what the user last approved: there is nothing to approve.`,
      );
    }
    if (shouldAutoApproveSubstratDesign({ ctx, starter })) {
      try {
        return withCrudNote(
          `${delta}\n\n${await autoApproveSubstratDesign(ctx, result.digest)}`,
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logger.warn(
          `Automatic approval of ${result.digest} failed: ${message}`,
        );
        ctx.onXmlComplete(
          `<dyad-status title="The design couldn't be approved automatically" state="error">\n${escapeXmlContent(message)}\n</dyad-status>`,
        );
        return withCrudNote(
          `${delta}\n\nDigest: ${result.digest}. Spec-version impact: ${result.bump}.\n\nDyad tried to approve this design automatically and couldn't: ${message}\n\nWalk the user through the delta and tell them they can approve it in the Spec tab of Dyad's preview panel. Never run \`substrat plan --approve\`.`,
        );
      }
    }
    const next = isSubstratDesignPhase(ctx)
      ? "Walk the user through this delta in their own words, above all who is denied what, and stop. The user approves the design themselves, in the Spec tab of Dyad's preview panel; never run `substrat plan --approve`."
      : "Show the user this delta. They approve it themselves, in the Spec tab of Dyad's preview panel; never run `substrat plan --approve`.";
    return withCrudNote(
      `${delta}\n\nDigest: ${result.digest}. Spec-version impact: ${result.bump}.\n\n${next}`,
    );
  },
};
