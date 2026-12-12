import { z } from "zod";
import { defineContract, createClient } from "../contracts/core";
import { SUBSTRAT_PHASES } from "../../shared/templates";

// =============================================================================
// Substrat Contracts
// =============================================================================

/** The concept delta against the design the user last approved. */
export const SubstratPlanSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    /** `substrat plan` as markdown, without the `--approve` command line. */
    markdown: z.string(),
    digest: z.string(),
    /** patch / minor / major / none. */
    bump: z.string(),
    /** False when the model is what was last approved. */
    approvable: z.boolean(),
  }),
  z.object({
    ok: z.literal(false),
    /** The CLI step that failed, e.g. `substrat surface`. */
    step: z.string(),
    output: z.string(),
  }),
]);
export type SubstratPlan = z.infer<typeof SubstratPlanSchema>;

export const SubstratApiOperationSchema = z.object({
  method: z.string(),
  path: z.string(),
  summary: z.string().nullable(),
});
export type SubstratApiOperation = z.infer<typeof SubstratApiOperationSchema>;

/** Everything the Spec tab shows for one Substrat app. */
export const SubstratSpecSchema = z.object({
  phase: z.enum(SUBSTRAT_PHASES).nullable(),
  /** `spec/concept.md`. */
  concept: z.string().nullable(),
  /** `PERMISSIONS.md`. */
  permissions: z.string().nullable(),
  /** `substrat model view` output: a self-contained page without scripts. */
  modelHtml: z.string().nullable(),
  /** From `openapi.json`, when the project emits one. */
  api: z.array(SubstratApiOperationSchema).nullable(),
  plan: SubstratPlanSchema,
  /** Pre-fills the approver's name (`git config user.name`). */
  defaultApprover: z.string().nullable(),
});
export type SubstratSpec = z.infer<typeof SubstratSpecSchema>;

export const ApproveSubstratDesignInputSchema = z.object({
  appId: z.number(),
  /** The digest of the delta the user read. A different delta is refused. */
  digest: z.string().min(1),
  by: z.string().trim().min(1).max(200),
  why: z.string().trim().min(1).max(4000),
});
export type ApproveSubstratDesignInput = z.infer<
  typeof ApproveSubstratDesignInputSchema
>;

export const ApproveSubstratDesignResultSchema = z.object({
  digest: z.string(),
  commitHash: z.string(),
  phase: z.enum(SUBSTRAT_PHASES),
  /** What Dyad generated from the approved design (migration, entry, client). */
  generated: z.array(z.string()),
  /** What it couldn't generate, for the agent to finish. */
  problems: z.array(z.string()),
});
export type ApproveSubstratDesignResult = z.infer<
  typeof ApproveSubstratDesignResultSchema
>;

export const substratContracts = {
  /**
   * Regenerate the app's artifacts and read what the Spec tab shows, the
   * concept delta included.
   */
  getSpec: defineContract({
    channel: "substrat:get-spec",
    input: z.object({ appId: z.number() }),
    output: SubstratSpecSchema,
  }),
  /**
   * Record the user's approval of the delta with `digest`, commit it, move
   * the approved ref and leave the design phase.
   */
  approveDesign: defineContract({
    channel: "substrat:approve-design",
    input: ApproveSubstratDesignInputSchema,
    output: ApproveSubstratDesignResultSchema,
  }),
} as const;

// =============================================================================
// Substrat Client
// =============================================================================

export const substratClient = createClient(substratContracts);
