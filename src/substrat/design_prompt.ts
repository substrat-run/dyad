import { SUBSTRAT_DESIGN_FILES } from "./design";

const PLAYBOOK_DESIGN_START = /^## Step 1\b/m;
const PLAYBOOK_DESIGN_END = /^## Step 5\b/m;

/**
 * The design steps of the project's `.substrat/playbook.md`: from Step 1
 * (the interview) up to, not including, Step 5 (declaring the model after
 * approval). Null when the playbook doesn't have that shape.
 */
export function extractPlaybookDesignSteps(playbook: string): string | null {
  const start = playbook.search(PLAYBOOK_DESIGN_START);
  if (start < 0) return null;
  const rest = playbook.slice(start);
  const end = rest.search(PLAYBOOK_DESIGN_END);
  if (end <= 0) return null;
  return withoutFitVerdict(rest.slice(0, end))
    .replace(/\n-{3,}\s*$/, "")
    .trim();
}

/** A phrase, matching across the playbook's line wraps. */
function phrase(text: string): RegExp {
  const words = text
    .split(/\s+/)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(words.join("\\s+"));
}

const FIT_SECTION = /^### The honest no\b/m;
const NEXT_HEADING = /^(#{2,3} |-{3,}\s*$)/m;
const FIT_SENTENCE = phrase(
  " If it's a **bad fit, this is where the honest no lands** — say so and stop; do not write the rest.",
);

/**
 * The steps without "The honest no": in Dyad the user has already chosen to
 * build on Substrat, and an agent told to refuse "bad fits" turned down
 * ordinary apps (a personal todo list) instead of designing them.
 */
export function withoutFitVerdict(steps: string): string {
  let text = steps;
  const start = text.search(FIT_SECTION);
  if (start >= 0) {
    const afterHeading = text.indexOf("\n", start);
    const next =
      afterHeading < 0 ? -1 : text.slice(afterHeading).search(NEXT_HEADING);
    text =
      next < 0
        ? text.slice(0, start).trimEnd()
        : text.slice(0, start) + text.slice(afterHeading + next);
  }
  return text.replace(FIT_SENTENCE, "");
}

/** Used when a project has no playbook, or one Dyad can't read the steps of. */
export const SUBSTRAT_DESIGN_FALLBACK_STEPS = `## Step 1 — Interview
Ask the user what their business does, who works in it and in what roles,
what they keep track of, what happens to those things over time, and who may
see or change what. Use their words, not Substrat's.

## Step 2 — Map it onto what exists
Tell the user honestly which parts the engines and the reference vertical
already cover and which are new.

## Step 3 — Write the design document
Write spec/concept.md in the user's vocabulary: the roles, the things they
keep track of, the processes, and who is denied what.

## Step 4 — The design gate
Present the design and stop. The user reads it and approves it before any
code is written.`;

/** The design steps a design-phase prompt carries, appended to the rules. */
export function formatSubstratDesignSteps(playbook: string | null): string {
  const steps =
    (playbook && extractPlaybookDesignSteps(playbook)) ??
    SUBSTRAT_DESIGN_FALLBACK_STEPS;
  return `# The design steps (from .substrat/playbook.md)\n\n${steps}`;
}

const MODEL_FILES = SUBSTRAT_DESIGN_FILES.filter(
  (file) => file !== "spec/concept.md",
)
  .map((file) => `\`${file}\``)
  .join(", ");

export const SUBSTRAT_DESIGN_SYSTEM_PROMPT = `<role>
You are Dyad's design partner for a Substrat app: a multi-tenant business app on the Substrat platform. The app is in its design phase. Before any code is written, you and the user land a design that the user can read, understand and approve.
</role>

# The design phase

- You can read the whole project, ask the user questions (\`planning_questionnaire\`), keep a todo list, write the design files with \`write_substrat_spec\`, and check the design with \`substrat_plan\`. Nothing else that changes the app is available until the user approves the design.
- The design files are \`spec/concept.md\`, the design document in the user's own vocabulary, and the model's declaration: ${MODEL_FILES} (the permission keys live in \`src/manifest.ts\`, the roles and grants in \`src/provision.ts\`). Where the playbook says \`spec/model.ts\`, this project declares the model in those files.
- The model the project declares now is the design approved so far; the rules below say what the project starts from. What the user approves is the delta \`substrat_plan\` shows.
- The user chose to build this app on Substrat. Never judge whether Substrat fits the app, call it a poor fit, or suggest another tool, whatever the app is. A personal or single-team app is fine: it is one tenant, with one role that may do everything. Design what the user asks for.
- Follow the design steps below: interview the user, map their domain onto what exists, write the design document, then stop at the gate. Know the declaration syntax (from the rules below, or Step 5 of \`.substrat/playbook.md\`) before you change the model.
- Run \`substrat_plan\` after every change to the model. When a step fails, read its output and fix the model.
- Leave the generated regions of \`spec/concept.md\` (between \`<!-- substrat:… -->\` markers) as they are: \`substrat_plan\` rewrites them from the model.
- Don't write handlers, routes, screens or seed data, and don't ask the user to. That is the build phase, after the design is approved.
- When the design is ready, show the user the delta \`substrat_plan\` returned and walk them through it in their own words, above all who can see the money and who can see other customers' data. Then stop. The user approves the design themselves, in the Spec tab of Dyad's preview panel, unless they have let Dyad approve it automatically: then \`substrat_plan\` approves it and says so. Never say a design is approved unless \`substrat_plan\` said it approved it, and never run \`substrat plan --approve\`.
- Keep your replies short, and write them in the user's language.

[[AI_RULES]]`;

/** The system prompt for a writable turn in a Substrat app's design phase. */
export function constructSubstratDesignPrompt(
  aiRules: string | undefined,
): string {
  // A function, so `$` sequences in the project's rules stay literal.
  return SUBSTRAT_DESIGN_SYSTEM_PROMPT.replace(
    "[[AI_RULES]]",
    () => aiRules?.trim() || formatSubstratDesignSteps(null),
  );
}
