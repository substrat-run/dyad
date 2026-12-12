import { describe, expect, it } from "vitest";
import { constructSystemPrompt } from "@/prompts/system_prompt";
import {
  SUBSTRAT_DESIGN_FALLBACK_STEPS,
  SUBSTRAT_DESIGN_SYSTEM_PROMPT,
  constructSubstratDesignPrompt,
  extractPlaybookDesignSteps,
} from "./design_prompt";

describe("extractPlaybookDesignSteps", () => {
  it("takes Step 1 up to Step 5, without the trailing rule", () => {
    const steps = extractPlaybookDesignSteps(
      "# Playbook\nIntro\n\n## Step 1 — Interview\nAsk.\n\n## Step 4 — Gate\nStop.\n\n---\n\n## Step 5 — Declare\nCode.",
    );
    expect(steps).toBe(
      "## Step 1 — Interview\nAsk.\n\n## Step 4 — Gate\nStop.",
    );
  });

  it("leaves out the playbook's honest no, in Step 2 and in Step 3", () => {
    const playbook = `## Step 1 — Interview
Ask.

### Deliver it like this

Tiers.

### The honest no

Substrat is the wrong tool for plenty. Say so — it's what makes the yes trustworthy. Bad
fits: single-tenant apps, pure CRUD with no permission story. If it's a bad fit, say why,
name a better tool, and stop. Do not scaffold.

---

## Step 3 — Write the design document

3. **What already exists vs. what's yours** — the coverage map as tiers: the kernel
   (free), the engines you compose, the connectors, and the Tier-3 vocabulary/pricing/
   screens that are yours. If it's a **bad fit, this is where the honest no lands** — say
   so and stop; do not write the rest.
4. **Who is denied what** — the load-bearing section.

## Step 5 — Declare
Code.`;
    const steps = extractPlaybookDesignSteps(playbook)!;
    expect(steps).not.toMatch(/honest no|bad fit|wrong tool|better tool/i);
    expect(steps).toContain(
      "### Deliver it like this\n\nTiers.\n\n---\n\n## Step 3",
    );
    expect(steps).toContain(
      "screens that are yours.\n4. **Who is denied what**",
    );
  });

  it("is null for a playbook of another shape", () => {
    expect(extractPlaybookDesignSteps("# Notes\nNothing here.")).toBeNull();
    expect(extractPlaybookDesignSteps("## Step 1 — Only\nNo end.")).toBeNull();
  });
});

describe("constructSubstratDesignPrompt", () => {
  it("carries the project's rules verbatim, `$` sequences included", () => {
    const rules = "Costs are $& and $1 in this domain.";
    const prompt = constructSubstratDesignPrompt(rules);
    expect(prompt).toContain(rules);
    expect(prompt).not.toContain("[[AI_RULES]]");
  });

  it("falls back to the short design steps without rules", () => {
    expect(constructSubstratDesignPrompt(undefined)).toContain(
      SUBSTRAT_DESIGN_FALLBACK_STEPS,
    );
  });

  it("leaves the approval to the user", () => {
    expect(SUBSTRAT_DESIGN_SYSTEM_PROMPT).toContain(
      "never run `substrat plan --approve`",
    );
  });
});

describe("constructSystemPrompt for a Substrat app in design", () => {
  const base = {
    aiRules: "PROJECT RULES",
    enableTurboEditsV2: false,
    substratDesign: true,
  };

  it("designs in writable Agent and Build turns", () => {
    for (const chatMode of ["local-agent", "build"] as const) {
      const prompt = constructSystemPrompt({ ...base, chatMode });
      expect(prompt.startsWith("<role>\nYou are Dyad's design partner")).toBe(
        true,
      );
      expect(prompt).toContain("PROJECT RULES");
    }
  });

  it("leaves Ask and Plan turns as they are", () => {
    const ask = constructSystemPrompt({
      ...base,
      chatMode: "local-agent",
      readOnly: true,
    });
    const plan = constructSystemPrompt({ ...base, chatMode: "plan" });
    for (const prompt of [ask, plan]) {
      expect(prompt).not.toContain("design partner");
      expect(prompt).toContain("PROJECT RULES");
    }
  });

  it("is off for apps outside the design phase", () => {
    const prompt = constructSystemPrompt({
      ...base,
      substratDesign: false,
      chatMode: "local-agent",
    });
    expect(prompt).not.toContain("design partner");
  });
});
