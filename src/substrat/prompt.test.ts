import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readAiRules } from "@/prompts/system_prompt";
import {
  SUBSTRAT_BUILD_PHASE_RULES,
  SUBSTRAT_FALLBACK_RULES,
  SUBSTRAT_IN_DYAD_RULES,
  SUBSTRAT_REFERENCE_DESIGN_RULES,
  SUBSTRAT_STARTER_BUILD_PHASE_RULES,
  SUBSTRAT_STARTER_DESIGN_RULES,
  readSubstratAiRules,
} from "./prompt";
import { SUBSTRAT_DESIGN_FALLBACK_STEPS } from "./design_prompt";

let appPath: string;
beforeEach(async () => {
  appPath = await mkdtemp(path.join(os.tmpdir(), "dyad-substrat-rules-"));
});
afterEach(async () => {
  await rm(appPath, { recursive: true, force: true });
});

describe("readSubstratAiRules", () => {
  it("uses the project's AGENTS.md, followed by how Dyad runs the app", async () => {
    await writeFile(
      path.join(appPath, "AGENTS.md"),
      "# Building on Substrat\n",
    );
    const rules = await readSubstratAiRules(appPath);
    expect(rules.startsWith("# Building on Substrat\n\n")).toBe(true);
    expect(rules).toContain(SUBSTRAT_IN_DYAD_RULES);
  });

  it("prefers the user's own AI_RULES.md", async () => {
    await writeFile(path.join(appPath, "AGENTS.md"), "agents");
    await writeFile(path.join(appPath, "AI_RULES.md"), "my rules");
    const rules = await readSubstratAiRules(appPath);
    expect(rules.startsWith("my rules")).toBe(true);
    expect(rules).not.toContain("agents");
  });

  it("falls back to short Substrat rules, never the React ones", async () => {
    const rules = await readSubstratAiRules(appPath);
    expect(rules).toContain(SUBSTRAT_FALLBACK_RULES);
    expect(rules).not.toMatch(/shadcn|React Router/);
  });

  it("sends model changes through substrat_plan and leaves approving to the user", () => {
    expect(SUBSTRAT_IN_DYAD_RULES).toContain("run the `substrat_plan`");
    expect(SUBSTRAT_IN_DYAD_RULES).toContain(
      "Never run `substrat plan --approve`",
    );
  });
});

describe("readSubstratAiRules in the design phase", () => {
  const playbook = [
    "# Playbook",
    "Intro.",
    "## Step 1 — Interview",
    "Ask.",
    "## Step 4 — The design gate. STOP HERE.",
    "Stop.",
    "",
    "---",
    "",
    "## Step 5 — Declare the model",
    "Code.",
  ].join("\n");

  it("adds the playbook's design steps, and only those", async () => {
    await mkdir(path.join(appPath, ".substrat"));
    await writeFile(path.join(appPath, ".substrat", "playbook.md"), playbook);
    const rules = await readSubstratAiRules(appPath, { phase: "design" });
    expect(rules).toContain(SUBSTRAT_IN_DYAD_RULES);
    expect(rules).toContain("## Step 1 — Interview");
    expect(rules).toContain("## Step 4 — The design gate");
    expect(rules).not.toContain("Step 5");
    expect(rules).not.toContain("Intro.");
  });

  it("falls back to Dyad's short design steps without a playbook", async () => {
    const rules = await readSubstratAiRules(appPath, { phase: "design" });
    expect(rules).toContain(SUBSTRAT_DESIGN_FALLBACK_STEPS);
  });

  it("leaves the steps out once the design is past", async () => {
    await mkdir(path.join(appPath, ".substrat"));
    await writeFile(path.join(appPath, ".substrat", "playbook.md"), playbook);
    for (const phase of ["build", null] as const) {
      const rules = await readSubstratAiRules(appPath, { phase });
      expect(rules).not.toContain("design steps");
    }
  });

  it("keeps an older app's build out of node_modules too", () => {
    expect(SUBSTRAT_BUILD_PHASE_RULES).toContain("Don't search `node_modules`");
  });

  it("tells the build to rewire the entry when the reference model goes", () => {
    expect(SUBSTRAT_BUILD_PHASE_RULES).toContain("`substrat.entry`");
    expect(SUBSTRAT_BUILD_PHASE_RULES).toContain("`ownerRole`");
    expect(SUBSTRAT_BUILD_PHASE_RULES).toContain("run `substrat entry`");
  });

  it("tells the agent the design is approved once it is", async () => {
    expect(await readSubstratAiRules(appPath, { phase: "build" })).toContain(
      SUBSTRAT_BUILD_PHASE_RULES,
    );
    for (const phase of ["design", null] as const) {
      expect(await readSubstratAiRules(appPath, { phase })).not.toContain(
        SUBSTRAT_BUILD_PHASE_RULES,
      );
    }
  });

  describe("an app started from Dyad's starter", () => {
    beforeEach(async () => {
      await mkdir(path.join(appPath, "app", "src"), { recursive: true });
      await writeFile(path.join(appPath, "app", "src", "screens.tsx"), "");
    });

    it("designs from scratch, deriving what it can, with a worked example", async () => {
      const rules = await readSubstratAiRules(appPath, { phase: "design" });
      expect(rules).toContain(SUBSTRAT_STARTER_DESIGN_RULES);
      expect(rules).not.toContain(SUBSTRAT_REFERENCE_DESIGN_RULES);
      expect(rules).toContain(SUBSTRAT_DESIGN_FALLBACK_STEPS);
      expect(SUBSTRAT_STARTER_DESIGN_RULES).toContain("derive: 'create'");
      expect(SUBSTRAT_STARTER_DESIGN_RULES).toContain(
        "defineEntities({\n  note: {",
      );
      expect(SUBSTRAT_STARTER_DESIGN_RULES).toContain("'app/update-note': {");
      expect(SUBSTRAT_STARTER_DESIGN_RULES).not.toMatch(/bike/i);
    });

    it("says the page already works and builds only what's beyond it", async () => {
      const rules = await readSubstratAiRules(appPath, { phase: "build" });
      expect(rules).toContain(SUBSTRAT_STARTER_BUILD_PHASE_RULES);
      expect(rules).not.toContain(SUBSTRAT_BUILD_PHASE_RULES);
      expect(SUBSTRAT_STARTER_BUILD_PHASE_RULES).toContain("`createClient()`");
      expect(SUBSTRAT_STARTER_BUILD_PHASE_RULES).toContain(
        "the app's page already works",
      );
      expect(SUBSTRAT_STARTER_BUILD_PHASE_RULES).toContain(
        "`app/src/screens.generated.tsx`",
      );
      expect(SUBSTRAT_STARTER_BUILD_PHASE_RULES).toContain(
        "Don't write tests now",
      );
      expect(SUBSTRAT_STARTER_BUILD_PHASE_RULES).toContain(
        "Don't search `node_modules`",
      );
    });
  });

  it("reshapes the reference vertical in an app scaffolded with it", async () => {
    const rules = await readSubstratAiRules(appPath, { phase: "design" });
    expect(rules).toContain(SUBSTRAT_REFERENCE_DESIGN_RULES);
    expect(rules).not.toContain(SUBSTRAT_STARTER_DESIGN_RULES);
  });

  it("reaches readAiRules", async () => {
    expect(
      await readAiRules(appPath, {
        appType: "substrat",
        substratPhase: "design",
      }),
    ).toContain(SUBSTRAT_DESIGN_FALLBACK_STEPS);
  });
});

describe("readAiRules", () => {
  it("reads Substrat rules for a Substrat app", async () => {
    await writeFile(path.join(appPath, "AGENTS.md"), "agents");
    expect(await readAiRules(appPath, { appType: "substrat" })).toContain(
      SUBSTRAT_IN_DYAD_RULES,
    );
  });

  it("keeps the React default for other apps without AI_RULES.md", async () => {
    await writeFile(path.join(appPath, "AGENTS.md"), "agents");
    const rules = await readAiRules(appPath);
    expect(rules).not.toContain("agents");
    expect(rules).not.toContain(SUBSTRAT_IN_DYAD_RULES);
  });
});
