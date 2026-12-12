import os from "node:os";
import path from "node:path";
import { promises as fs } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentContext } from "./types";

const { runSubstratDesignCheck, addMissingCrudOperations, planMigration } =
  vi.hoisted(() => ({
    runSubstratDesignCheck: vi.fn(),
    addMissingCrudOperations: vi.fn(),
    planMigration: vi.fn(),
  }));
vi.mock("@/substrat/cli", () => ({ runSubstratDesignCheck }));
vi.mock("@/substrat/crud_operations", () => ({ addMissingCrudOperations }));
vi.mock("@/substrat/generate", () => ({ planMigration }));
const {
  settings,
  approveSubstratDesign,
  readGitUserName,
  executeExternalLifecycle,
  setPhase,
  continueBuildingAfterTurn,
} = vi.hoisted(() => ({
  settings: { substratAutoApproveDesign: undefined as boolean | undefined },
  approveSubstratDesign: vi.fn(),
  readGitUserName: vi.fn(),
  executeExternalLifecycle: vi.fn(),
  setPhase: vi.fn(),
  continueBuildingAfterTurn: vi.fn(),
}));
vi.mock("@/substrat/continue_building", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/substrat/continue_building")>()),
  continueBuildingAfterTurn,
}));
vi.mock("@/main/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/main/settings")>()),
  readSettings: () => settings,
}));
vi.mock("@/substrat/spec", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/substrat/spec")>()),
  approveSubstratDesign,
  readGitUserName,
}));
vi.mock("@/ipc/services/app_operation_coordinator", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/ipc/services/app_operation_coordinator")
  >()),
  appOperationCoordinator: {
    run: (_request: unknown, operation: () => unknown) => operation(),
  },
}));
vi.mock("@/ipc/services/app_run_actor_service", () => ({
  appRunActorService: { executeExternalLifecycle },
}));
vi.mock("@/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db")>()),
  db: {
    update: () => ({
      set: (values: unknown) => ({
        where: () => setPhase(values),
      }),
    }),
  },
}));
vi.mock("@/ipc/utils/cloud_sandbox_provider", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/ipc/utils/cloud_sandbox_provider")
  >()),
  queueCloudSandboxSnapshotSync: vi.fn(),
}));

import { substratPlanTool, writeSubstratSpecTool } from "./substrat_design";
import { withoutApproveCommand } from "@/substrat/spec";
import { TOOL_DEFINITIONS, shouldIncludeTool } from "../tool_definitions";

const CONCEPT = `# Loan desk

<!-- substrat:entities -->
erDiagram
<!-- /substrat:entities -->

Prose.
`;

let appPath: string;
let ctx: AgentContext;

beforeEach(async () => {
  appPath = await fs.mkdtemp(path.join(os.tmpdir(), "dyad-substrat-design-"));
  await fs.mkdir(path.join(appPath, "spec"));
  await fs.writeFile(path.join(appPath, "spec", "concept.md"), CONCEPT);
  ctx = {
    appId: 1,
    appPath,
    chatId: 1,
    referencedApps: new Map(),
    appType: "substrat",
    substratPhase: "design",
    onXmlStream: vi.fn(),
    onXmlComplete: vi.fn(),
  } as unknown as AgentContext;
  runSubstratDesignCheck.mockReset();
  addMissingCrudOperations
    .mockReset()
    .mockResolvedValue({ added: [], entities: [], problems: [] });
  planMigration.mockReset().mockResolvedValue({ kind: "up-to-date" });
  settings.substratAutoApproveDesign = undefined;
  approveSubstratDesign.mockReset().mockResolvedValue({
    commitHash: "abc123",
    generated: ["src/migrations.ts: the migration for `task`"],
    problems: [],
  });
  readGitUserName.mockReset().mockResolvedValue("Greta");
  executeExternalLifecycle.mockReset().mockResolvedValue(undefined);
  setPhase.mockReset();
  continueBuildingAfterTurn.mockReset().mockResolvedValue("dispatched");
});

/** Makes the app look like one started from Dyad's starter. */
async function makeStarter() {
  await fs.mkdir(path.join(appPath, "app", "src"), { recursive: true });
  await fs.writeFile(path.join(appPath, "app", "src", "screens.tsx"), "");
}

afterEach(async () => {
  await fs.rm(appPath, { recursive: true, force: true });
});

function availableTools(
  context: AgentContext,
  options: Parameters<typeof shouldIncludeTool>[2] = {},
): string[] {
  return TOOL_DEFINITIONS.filter(
    (tool) =>
      tool.name !== "run_shell" && shouldIncludeTool(tool, context, options),
  ).map((tool) => tool.name);
}

describe("the Substrat design phase's tools", () => {
  it("keeps reading, asking and the design tools, and nothing else that writes", () => {
    const names = availableTools(ctx);
    expect(names).toEqual(
      expect.arrayContaining([
        "read_file",
        "list_files",
        "grep",
        "planning_questionnaire",
        "update_todos",
        "write_substrat_spec",
        "substrat_plan",
      ]),
    );
    for (const name of [
      "write_file",
      "search_replace",
      "delete_file",
      "add_dependency",
      "execute_sql",
      "restart_app",
      "write_app_blueprint",
    ]) {
      expect(names, name).not.toContain(name);
    }
  });

  it("does the same in Build mode's tool profile", () => {
    const names = availableTools(ctx, { toolProfile: "build" });
    expect(names).toContain("write_substrat_spec");
    expect(names).toContain("substrat_plan");
    expect(names).not.toContain("write_file");
  });

  it("gives Ask and Plan turns neither design tool", () => {
    for (const options of [{ readOnly: true }, { planModeOnly: true }]) {
      const names = availableTools(ctx, options);
      expect(names).not.toContain("write_substrat_spec");
      expect(names).not.toContain("substrat_plan");
    }
  });

  it("hands the app back to the ordinary tools once the design is approved", () => {
    const names = availableTools({ ...ctx, substratPhase: "build" });
    expect(names).toContain("write_file");
    expect(names).toContain("substrat_plan");
    expect(names).not.toContain("write_substrat_spec");
  });

  it("offers neither design tool to other apps", () => {
    const names = availableTools({
      ...ctx,
      appType: null,
      substratPhase: null,
    });
    expect(names).not.toContain("write_substrat_spec");
    expect(names).not.toContain("substrat_plan");
  });
});

describe("write_substrat_spec", () => {
  it("writes the model's declaration", async () => {
    await expect(
      writeSubstratSpecTool.execute(
        { path: "src/entities.ts", content: "export {};\n" },
        ctx,
      ),
    ).resolves.toBe("Successfully wrote src/entities.ts");
    await expect(
      fs.readFile(path.join(appPath, "src", "entities.ts"), "utf8"),
    ).resolves.toBe("export {};\n");
  });

  it("refuses files outside the design", async () => {
    await expect(
      writeSubstratSpecTool.execute(
        { path: "src/routes.ts" as "src/model.ts", content: "x" },
        ctx,
      ),
    ).rejects.toThrow(/isn't a design file/);
  });

  it("rewrites the prose of spec/concept.md", async () => {
    const next = CONCEPT.replace("Prose.", "Who is denied what.");
    await writeSubstratSpecTool.execute(
      { path: "spec/concept.md", content: next },
      ctx,
    );
    await expect(
      fs.readFile(path.join(appPath, "spec", "concept.md"), "utf8"),
    ).resolves.toBe(next);
  });

  it("refuses edits inside a generated region and keeps the file", async () => {
    await expect(
      writeSubstratSpecTool.execute(
        {
          path: "spec/concept.md",
          content: CONCEPT.replace("erDiagram", "erDiagram\n  loaner"),
        },
        ctx,
      ),
    ).rejects.toThrow(/substrat:entities/);
    await expect(
      fs.readFile(path.join(appPath, "spec", "concept.md"), "utf8"),
    ).resolves.toBe(CONCEPT);
  });
});

describe("substrat_plan", () => {
  const delta = [
    "# Concept delta",
    "Entities: added `loaner`.",
    'Approving writes it to the Decisions log: `substrat plan --approve e3ed4cc6e5d2 --by "<name>" --why "<why>"`.',
  ].join("\n");

  it("never hands the agent the approve command", () => {
    expect(withoutApproveCommand(delta)).toBe(
      "# Concept delta\nEntities: added `loaner`.",
    );
  });

  it("returns the delta and asks the agent to stop at the gate", async () => {
    runSubstratDesignCheck.mockResolvedValue({
      ok: true,
      markdown: delta,
      digest: "e3ed4cc6e5d2",
      bump: "minor",
      approvable: true,
    });
    const result = await substratPlanTool.execute({}, ctx);
    expect(runSubstratDesignCheck).toHaveBeenCalledWith({
      appPath,
      signal: undefined,
    });
    expect(result).toContain("Entities: added `loaner`.");
    expect(result).toContain("Digest: e3ed4cc6e5d2");
    expect(result).toContain("and stop");
    expect(result).not.toContain("--approve e3ed4cc6e5d2");
    expect(ctx.onXmlComplete).toHaveBeenCalledWith(
      expect.stringContaining('title="Design delta e3ed4cc6e5d2 (minor)"'),
    );
  });

  it("says when there is nothing to approve", async () => {
    runSubstratDesignCheck.mockResolvedValue({
      ok: true,
      markdown: "_Nothing to approve._",
      digest: "abc",
      bump: "none",
      approvable: false,
    });
    await expect(substratPlanTool.execute({}, ctx)).resolves.toContain(
      "there is nothing to approve",
    );
  });

  it("returns a failing step for the agent to fix", async () => {
    runSubstratDesignCheck.mockResolvedValue({
      ok: false,
      step: "substrat surface",
      output: "src/entities.ts(3,1): error TS1005",
    });
    const result = await substratPlanTool.execute({}, ctx);
    expect(result).toContain("`substrat surface` failed");
    expect(result).toContain("TS1005");
    expect(ctx.onXmlComplete).toHaveBeenCalledWith(
      expect.stringContaining('state="error"'),
    );
  });

  it("tells the agent which operations Dyad wrote before the check", async () => {
    addMissingCrudOperations.mockResolvedValue({
      added: ["app/create-task", "app/list-tasks"],
      entities: ["task"],
      notes: ["`list` has no derived delete: `task` rows belong to it"],
      problems: [],
    });
    runSubstratDesignCheck.mockResolvedValue({
      ok: true,
      markdown: delta,
      digest: "e3ed4cc6e5d2",
      bump: "minor",
      approvable: true,
    });
    const result = await substratPlanTool.execute({}, ctx);
    expect(addMissingCrudOperations).toHaveBeenCalledWith(appPath, undefined);
    expect(result).toMatch(
      /^Dyad wrote the derived operations of `task` into src\/operations\.ts \(app\/create-task, app\/list-tasks\)/,
    );
    expect(result).toContain(
      "`list` has no derived delete: `task` rows belong to it.",
    );
    expect(result).toContain("Digest: e3ed4cc6e5d2");
  });

  it("stops a starter design whose migration can't be generated", async () => {
    await makeStarter();
    runSubstratDesignCheck.mockResolvedValue({
      ok: true,
      markdown: delta,
      digest: "e3ed4cc6e5d2",
      bump: "minor",
      approvable: true,
    });
    planMigration.mockResolvedValue({
      kind: "error",
      message:
        "emit-sql: task.completed is z.boolean(), which stores as INTEGER",
    });
    const result = await substratPlanTool.execute({}, ctx);
    expect(result).toContain("task.completed is z.boolean()");
    expect(result).not.toContain("Digest:");
    expect(ctx.onXmlComplete).toHaveBeenCalledWith(
      expect.stringContaining('state="error"'),
    );
  });

  it("leaves other apps' migrations to their own tools", async () => {
    runSubstratDesignCheck.mockResolvedValue({
      ok: true,
      markdown: delta,
      digest: "e3ed4cc6e5d2",
      bump: "minor",
      approvable: true,
    });
    await substratPlanTool.execute({}, ctx);
    expect(planMigration).not.toHaveBeenCalled();
  });
  describe("in an app started from Dyad's starter", () => {
    beforeEach(async () => {
      await makeStarter();
      runSubstratDesignCheck.mockResolvedValue({
        ok: true,
        markdown: delta,
        digest: "e3ed4cc6e5d2",
        bump: "minor",
        approvable: true,
      });
    });

    it("approves the design, generates it and restarts the app", async () => {
      const result = await substratPlanTool.execute({}, ctx);
      expect(approveSubstratDesign).toHaveBeenCalledWith({
        appPath,
        digest: "e3ed4cc6e5d2",
        by: "Greta",
        why: expect.stringContaining("Approved automatically by Dyad"),
        signal: undefined,
      });
      expect(setPhase).toHaveBeenCalledWith({ substratPhase: "build" });
      expect(executeExternalLifecycle).toHaveBeenCalledWith({
        appId: 1,
        operation: "restart",
        abortSignal: undefined,
      });
      expect(result).toContain("Dyad approved this design automatically");
      expect(result).toContain("- src/migrations.ts: the migration for `task`");
      expect(result).toContain("Dyad restarted the app");
      expect(result).toContain("Dyad starts a new turn");
      expect(continueBuildingAfterTurn).toHaveBeenCalledWith({
        chatId: 1,
        appId: 1,
        prompt: expect.stringContaining(
          "Dyad approved the design automatically (digest e3ed4cc6e5d2)",
        ),
      });
      // The rest of this turn can't approve again.
      expect(ctx.substratPhase).toBe("build");
      expect(result).not.toContain("Spec tab");
      expect(ctx.onXmlComplete).toHaveBeenLastCalledWith(
        expect.stringContaining(
          'title="Design e3ed4cc6e5d2 approved automatically" state="finished"',
        ),
      );
    });

    it("keeps the approval when the restart fails, and says so", async () => {
      executeExternalLifecycle.mockRejectedValue(new Error("port in use"));
      const result = await substratPlanTool.execute({}, ctx);
      expect(setPhase).toHaveBeenCalledWith({ substratPhase: "build" });
      expect(result).toContain("Dyad couldn't restart the app: port in use");
    });

    it("leaves the approval to the user when the setting is off", async () => {
      settings.substratAutoApproveDesign = false;
      const result = await substratPlanTool.execute({}, ctx);
      expect(approveSubstratDesign).not.toHaveBeenCalled();
      expect(result).toContain("Spec tab");
    });

    it("leaves the approval to the user in an isolated workspace", async () => {
      ctx.isolatedWorkspace = {
        workspaceId: 2,
        branch: "dyad/chat-1",
        targetBranch: "main",
      };
      await substratPlanTool.execute({}, ctx);
      expect(approveSubstratDesign).not.toHaveBeenCalled();
    });

    it("hands the approval back to the user when it fails", async () => {
      approveSubstratDesign.mockRejectedValue(
        new Error("Substrat refused the approval."),
      );
      const result = await substratPlanTool.execute({}, ctx);
      expect(setPhase).not.toHaveBeenCalled();
      expect(continueBuildingAfterTurn).not.toHaveBeenCalled();
      expect(result).toContain(
        "Dyad tried to approve this design automatically and couldn't: Substrat refused the approval.",
      );
      expect(result).toContain("Spec tab");
    });
  });

  it("never approves an app that didn't start from Dyad's starter", async () => {
    runSubstratDesignCheck.mockResolvedValue({
      ok: true,
      markdown: delta,
      digest: "e3ed4cc6e5d2",
      bump: "minor",
      approvable: true,
    });
    await substratPlanTool.execute({}, ctx);
    expect(approveSubstratDesign).not.toHaveBeenCalled();
  });
});
