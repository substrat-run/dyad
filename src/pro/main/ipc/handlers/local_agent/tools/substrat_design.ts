import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import log from "electron-log";
import { DyadError, DyadErrorKind } from "@/errors/dyad_error";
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

/**
 * `substrat plan` closes with the exact `--approve` command. The approval is
 * the user's, so the agent never sees it as a line to run.
 */
export function withoutApproveCommand(markdown: string): string {
  return markdown
    .split("\n")
    .filter((line) => !line.includes("--approve"))
    .join("\n")
    .trim();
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
    const result = await runSubstratDesignCheck({
      appPath: ctx.appPath,
      signal: ctx.abortSignal,
    });

    if (!result.ok) {
      const body = `\`${result.step}\` failed:\n\n${result.output}`;
      ctx.onXmlComplete(
        `<dyad-status title="${escapeXmlAttr(`${result.step} failed`)}" state="error">\n${escapeXmlContent(body)}\n</dyad-status>`,
      );
      return `${body}\n\nThis is usually the model not compiling. Fix the model and run substrat_plan again.`;
    }

    const delta = withoutApproveCommand(result.markdown);
    const title = result.approvable
      ? `Design delta ${result.digest} (${result.bump})`
      : "Nothing to approve";
    ctx.onXmlComplete(
      `<dyad-status title="${escapeXmlAttr(title)}" state="finished">\n${escapeXmlContent(delta)}\n</dyad-status>`,
    );

    if (!result.approvable) {
      return `${delta}\n\nThe model is what the user last approved: there is nothing to approve.`;
    }
    const next = isSubstratDesignPhase(ctx)
      ? "Walk the user through this delta in their own words, above all who is denied what, and stop. The user approves the design themselves in Dyad; never run `substrat plan --approve`."
      : "Show the user this delta. They approve it themselves; never run `substrat plan --approve`.";
    return `${delta}\n\nDigest: ${result.digest}. Spec-version impact: ${result.bump}.\n\n${next}`;
  },
};
