import fs from "node:fs/promises";
import path from "node:path";
import log from "electron-log";
import type { SubstratPhase } from "@/shared/templates";
import { formatSubstratDesignSteps } from "./design_prompt";

const logger = log.scope("substrat_prompt");

/**
 * Used only when a Substrat project has neither `AI_RULES.md` nor the
 * `AGENTS.md` its scaffold writes. The project's own file is pinned to the
 * kernel it installs, so it always wins over anything Dyad could ship.
 */
export const SUBSTRAT_FALLBACK_RULES = `# Building on Substrat

This project is a Substrat app: a multi-tenant business app on the Substrat
kernel. Tenancy, permissions, events and audit come from the kernel; the app
owns its vocabulary, roles and screens.

- The model is in \`src/entities.ts\` and \`src/operations.ts\`. Generated
  files (\`model.json\`, \`PERMISSIONS.md\`, \`src/worker.generated.ts\` and the
  generated regions of \`spec/concept.md\`) are written by \`substrat surface\`;
  never edit them by hand.
- Read a published module's real surface from
  \`node_modules/@substrat-run/*/dist/index.d.ts\`; never guess at it.`;

/** How Dyad runs the app, and what the agent must leave to the user. */
export const SUBSTRAT_IN_DYAD_RULES = `# Working on this Substrat app in Dyad

- Dyad runs the app with \`pnpm run dev\`: a local sign-in issuer with test
  personas, and the app's API. Both run on this computer, with no account or
  network needed. The preview shows the app's \`/\`; until the app serves a
  page there, Dyad shows its own landing page in its place.
- The app's data lives in \`.data/\`. It is not part of the code: don't commit
  it, and don't delete it unless the user asks.
- Don't add Supabase, Neon or any other database. Every tenant already has its
  own database in Substrat.
- Changes to the model (entities, operations, roles, permissions, lifecycles)
  pass the design gate. After changing the model, run the \`substrat_plan\`
  tool, which regenerates the artifacts and shows the delta against the
  design the user last approved, and show the user that delta.
- Never run \`substrat plan --approve\` or pass any \`--ack-*\` flag. Approving a
  design or acknowledging a migration is the user's decision, and Dyad refuses
  these commands from the agent.
- Don't run \`substrat login\`, \`substrat push\` or other deploy commands.`;

/** Once the user has approved the design in Dyad's Spec tab. */
export const SUBSTRAT_BUILD_PHASE_RULES = `# The design is approved

- The user approved the design in Dyad's Spec tab: \`spec/concept.md\` and the
  model are what they agreed to. Build that design, following the playbook in
  \`.substrat/playbook.md\` from Step 5 on: reshape the reference vertical into
  their domain rather than starting from scratch.
- The reference vertical's wiring outlives its model. The \`"substrat"\` →
  \`"entry"\` section of \`package.json\` still names its operation exports
  (\`operations\`, \`model\`), its owner role (\`ownerRole\`) and its routes, and
  \`src/worker.generated.ts\` is emitted from that section. When you replace the
  reference model, point \`substrat.entry\` at the new exports and at an owner
  role \`src/provision.ts\` defines, fix every module that still imports the old
  exports, then run \`substrat entry\` to re-emit \`src/worker.generated.ts\`
  (\`substrat entry --check\` exits 1 while it is stale). Until they agree,
  \`substrat serve\` refuses to start and the app doesn't run.
- Don't change the model to make the build pass. If a handler can't return
  what the model declares, say so and stop. A model change the user asks for
  goes through the gate again: run \`substrat_plan\` and show them the delta;
  they approve it in the Spec tab.`;

async function readOptional(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      logger.warn(`Couldn't read ${filePath}: ${error}`);
    }
    return null;
  }
}

/**
 * The rules for a Substrat app: the user's own `AI_RULES.md` if they wrote
 * one, else the project's `AGENTS.md`, followed by how Dyad runs the app.
 * Never Dyad's React rules, which describe a different kind of app.
 */
export async function readSubstratAiRules(
  appPath: string,
  options: { phase?: SubstratPhase | null } = {},
): Promise<string> {
  const projectRules =
    (await readOptional(path.join(appPath, "AI_RULES.md"))) ??
    (await readOptional(path.join(appPath, "AGENTS.md"))) ??
    SUBSTRAT_FALLBACK_RULES;
  const rules = `${projectRules.trimEnd()}\n\n${SUBSTRAT_IN_DYAD_RULES}\n`;
  if (options.phase === "build") {
    return `${rules}\n${SUBSTRAT_BUILD_PHASE_RULES}\n`;
  }
  if (options.phase !== "design") return rules;
  const playbook = await readOptional(
    path.join(appPath, ".substrat", "playbook.md"),
  );
  return `${rules}\n${formatSubstratDesignSteps(playbook)}\n`;
}
