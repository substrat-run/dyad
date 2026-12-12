import fs from "node:fs/promises";
import path from "node:path";
import log from "electron-log";
import type { SubstratPhase } from "@/shared/templates";
import { formatSubstratDesignSteps } from "./design_prompt";
import { isSubstratStarterProject } from "./starter";
import exampleEntitiesTs from "./starter/example-entities.ts.txt?raw";
import exampleOperationsTs from "./starter/example-operations.ts.txt?raw";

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
  network needed. The preview shows the app's \`/\`: its screens, when the
  app serves them there, and otherwise Dyad's own landing page.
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

/** The design phase of an app started from Dyad's empty starter. */
export const SUBSTRAT_STARTER_DESIGN_RULES = `# Designing this app's model

- The app was started from Dyad's empty starter: one module (\`app\`), one
  permission (\`app:use\`, in \`APP_PERMISSIONS\` and \`PERMISSION_DESCRIPTIONS\`
  in \`src/operations.ts\`), one role (\`owner\`, in \`src/provision.ts\`) and no
  entities. There is no reference vertical to reshape: declare the user's
  model from scratch.
- Declare the entities in \`src/entities.ts\` (\`appEntities\`) and keep
  that export name, and \`appOperations\` in \`src/operations.ts\`: the rest
  of the project is wired to them. \`src/model.ts\` and \`src/manifest.ts\`
  are derived from them; leave them as they are. A new permission goes in
  \`APP_PERMISSIONS\` with its description, and is granted to a role in
  \`src/provision.ts\`.
- The module's \`entitlementKey\` in \`src/manifest.ts\` and
  \`ENTITLEMENT_KEYS\` in \`src/provision.ts\` are the app's slug: installing
  the app grants its workspace exactly that key, and every operation of a
  module gated on any other key is refused. Leave both as they are.
  "operation not entitled: … tenant does not hold '…'" comes from an
  installed app, not from this code: the workspace runs another app, or
  hasn't installed this one. Never change these keys for it; tell the user
  to install this app from the Publish tab.
- Each entity: a \`table\` prefixed \`app_\`, \`id: z.string()\`, and
  \`created_at\`/\`updated_at\` strings declared as its \`stamps\`, as in the
  example. A column is \`z.string()\` (text, dates and times as ISO-8601) or
  \`z.number()\`; add \`.nullable()\` when it may be empty. A yes/no column is
  \`z.number().int().min(0).max(1)\` (0 or 1, shown as a checkbox), never
  \`z.boolean()\`: the database stores it as an integer, and the migration
  can't be generated from a boolean column. Don't declare a column
  \`z.enum([...])\`: Substrat reads an enum as a lifecycle state, and the
  derived add and change operations refuse it. A choice from a fixed set
  (a priority, a category) is a \`z.string()\`, with the choices named in
  \`spec/concept.md\`.
- You don't write the usual operations. When you run \`substrat_plan\`, Dyad
  writes the five derived ones (list, read, add, change, delete) into
  \`src/operations.ts\` for every entity that has no operation yet, and they
  are part of the delta the user approves. So declare the entities, run
  \`substrat_plan\`, and leave those operations as Dyad wrote them.
- Write an operation yourself only for behaviour those five don't have, and
  derive it when you can (\`derive: 'archive' | 'unarchive' | 'trash' |
  'restore' | 'trashed'\` and the five above get their handler from the
  model, so the build writes nothing for them). Follow the shape of the
  generated ones: names \`app/<verb>-<noun>\`; \`http\` paths without
  \`/api\` (\`/notes/{id}\`, the platform adds the prefix); \`create\`,
  \`update\` and \`delete\` declare \`emits\`; \`update\` and \`delete\`
  check the permission on the row (\`permission: { key, entity, idFrom:
  'id' }\`) and \`update\` declares \`concurrency\`; every field an \`update\`
  (PATCH) takes, other than \`id\`, is optional; \`list\` declares \`paged\`.
  Give every operation the screens will call an \`http\` binding: the
  screens' typed API client is written from them.
- A row that belongs to another entity's row (a task in a list) declares
  \`parents: ['list']\` and a \`list_id: z.string()\` column; the screens
  then pick the list by name. The parent gets no derived delete, because the
  platform refuses one that would orphan its children; say so to the user
  if they expect to delete it.
- If an entity must not have all five (read-only, say), write its operations
  yourself before running \`substrat_plan\`; Dyad only adds them to an entity
  with none.
- The example below is a complete, working model of notes, with the
  operations exactly as Dyad writes them. You don't need to read
  \`node_modules\` to learn the syntax.

\`\`\`ts
// src/entities.ts
${exampleEntitiesTs.trim()}
\`\`\`

\`\`\`ts
// src/operations.ts, after substrat_plan
${exampleOperationsTs.trim()}
\`\`\``;

/** The design phase of an app scaffolded with the reference vertical. */
export const SUBSTRAT_REFERENCE_DESIGN_RULES = `# Designing this app's model

- The project starts as a working reference vertical, a bike-repair shop. Its
  model is the design approved so far. You reshape that model into the user's
  domain, and what the user approves is the delta \`substrat_plan\` shows.`;

/**
 * Once the user has approved the design of an app started from Dyad's
 * starter: the page comes first, and nothing Dyad generated is written again.
 */
export const SUBSTRAT_STARTER_BUILD_PHASE_RULES = `# The design is approved: the page already works

- The user approved the design, in Dyad's Spec tab or automatically through
  their setting: \`spec/concept.md\` and the model are what they agreed to.
- When the design was approved, Dyad generated and committed the database
  migration (\`src/migrations.ts\`), the worker entry
  (\`src/worker.generated.ts\`), the typed API client
  (\`app/src/api.generated.ts\`) and working screens
  (\`app/src/screens.generated.tsx\`: for each entity with a derived list, a
  screen that lists, adds, changes and deletes it as the model derives), and
  restarted the app. Don't write or edit those files by hand. The approval
  message says what was generated and whether anything failed; fix a failure
  first.
- So the app's page already works. Don't rebuild what the generated screens
  do. Build only what the design asks for beyond them: a handler in
  \`src/module.ts\` (\`operationsFor(appOperations)({ … })\`) for an operation
  without \`derive\` (a derived one needs none), and a screen the generated
  ones don't cover. If nothing is left, tell the user in a sentence or two
  that the app is ready in the preview and what they can do there, and stop.
- Screens are React in \`app/src/\`. \`screens.tsx\` shows the generated
  screens; change it there, keeping them or replacing them. \`crud.tsx\`'s
  components (\`EntityScreen\`, \`EntityForm\`) work with descriptions you
  write too. Call the API only through \`createClient()\` from
  \`./api.generated\` (a list returns \`{ entries, next }\`), never a \`fetch\`
  you write. \`pnpm dev\` rebuilds the page on every save.
- Check your work with \`pnpm run typecheck\`. Don't write tests now; the user
  will ask for them later.
- Don't search \`node_modules\` to find out how Substrat works: \`AGENTS.md\`
  and \`.substrat/playbook.md\` describe it, and \`app/src/api.generated.ts\`
  says what each operation takes and returns. Open a package's
  \`dist/index.d.ts\` only to check one export you are about to use.
- \`pnpm dev\` re-emits the worker entry each time the app starts. If you
  rename the model's exports, point \`"substrat"\` → \`"entry"\` in
  \`package.json\` at the new names, or the app won't start.
- Don't change the model to make the build pass. If a screen needs an
  operation the model doesn't have, say so and stop. A model change the user
  asks for goes through the gate again: run \`substrat_plan\` and show them
  the delta; they approve it in the Spec tab, and Dyad regenerates the
  migration, the client and the screens.`;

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
- Don't search \`node_modules\` to find out how Substrat works: \`AGENTS.md\`
  and \`.substrat/playbook.md\` describe it, and the generated client (the
  file \`"substrat"\` → \`"client"\` → \`out\` in \`package.json\` names) says
  what each operation takes and returns. Open a package's
  \`dist/index.d.ts\` only to check one export you are about to use.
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
  if (options.phase !== "build" && options.phase !== "design") return rules;
  const starter = await isSubstratStarterProject(appPath);
  if (options.phase === "build") {
    const build = starter
      ? SUBSTRAT_STARTER_BUILD_PHASE_RULES
      : SUBSTRAT_BUILD_PHASE_RULES;
    return `${rules}\n${build}\n`;
  }
  const playbook = await readOptional(
    path.join(appPath, ".substrat", "playbook.md"),
  );
  const design = starter
    ? SUBSTRAT_STARTER_DESIGN_RULES
    : SUBSTRAT_REFERENCE_DESIGN_RULES;
  return `${rules}\n${design}\n\n${formatSubstratDesignSteps(playbook)}\n`;
}
