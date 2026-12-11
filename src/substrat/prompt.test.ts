import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readAiRules } from "@/prompts/system_prompt";
import {
  SUBSTRAT_FALLBACK_RULES,
  SUBSTRAT_IN_DYAD_RULES,
  readSubstratAiRules,
} from "./prompt";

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

  it("tells the agent the design base and that approving isn't its call", () => {
    expect(SUBSTRAT_IN_DYAD_RULES).toContain(
      "substrat plan --base refs/substrat/approved",
    );
    expect(SUBSTRAT_IN_DYAD_RULES).toContain(
      "Never run `substrat plan --approve`",
    );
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
