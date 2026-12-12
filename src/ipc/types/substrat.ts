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

/** What Substrat accepts as an app's slug. */
export const SUBSTRAT_SLUG = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** A valid slug made from any name: `My Todo App` → `my-todo-app`. */
export function substratSlugFrom(name: string): string | null {
  const slug = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63)
    .replace(/-+$/, "");
  return SUBSTRAT_SLUG.test(slug) ? slug : null;
}

export const SubstratWorkspaceSchema = z.object({
  /** What `--tenant` takes, e.g. `t-5ra4yxscep`. */
  id: z.string(),
  name: z.string(),
});
export type SubstratWorkspace = z.infer<typeof SubstratWorkspaceSchema>;

/**
 * A version waiting for a person: promoting it changes the permission
 * surface or the migrations, and Substrat wants that acknowledged.
 */
export const SubstratReviewSchema = z.object({
  versionId: z.string(),
  version: z.string(),
  /** `substrat promote --review-only`'s human-readable diff. */
  text: z.string(),
  /** The `--ack-*` flags the promotion needs. */
  needs: z.array(z.string()),
  /** Binds the acknowledgement to exactly the diff in `text`. */
  review: z.string(),
});
export type SubstratReview = z.infer<typeof SubstratReviewSchema>;

/** What the Substrat card under Publish shows for one app. */
export const SubstratPublishStateSchema = z.object({
  signedIn: z.boolean(),
  /** Who the CLI is signed in as. */
  account: z.string().nullable(),
  /** Why the state couldn't be read, e.g. an expired session. */
  error: z.string().nullable(),
  workspaces: z.array(SubstratWorkspaceSchema),
  /** The workspace the app is pinned to (`substrat.tenant` in package.json). */
  workspace: z.string().nullable(),
  /**
   * The app's slug as `substrat push` reads it: `substrat.slug` in
   * package.json, else the package name.
   */
  slug: z.string().nullable(),
  /** The version prod serves, once the app has been published. */
  live: z.object({ versionId: z.string(), version: z.string() }).nullable(),
  review: SubstratReviewSchema.nullable(),
  /** Where the installed app answers, once it is installed. */
  url: z.string().nullable(),
  /** The Substrat dashboard, where an app is installed. */
  dashboardUrl: z.string().nullable(),
});
export type SubstratPublishState = z.infer<typeof SubstratPublishStateSchema>;

export const SubstratPublishResultSchema = z.object({
  outcome: z.enum(["published", "waiting", "failed"]),
  /** The CLI's output, for when it failed. */
  output: z.string(),
  state: SubstratPublishStateSchema,
});
export type SubstratPublishResult = z.infer<typeof SubstratPublishResultSchema>;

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
  /** Who the Substrat CLI is signed in as, and where the app stands. */
  getPublishState: defineContract({
    channel: "substrat:get-publish-state",
    input: z.object({ appId: z.number() }),
    output: SubstratPublishStateSchema,
  }),
  /** `substrat login`: the CLI opens the browser and waits for it. */
  signIn: defineContract({
    channel: "substrat:sign-in",
    input: z.object({ appId: z.number() }),
    output: SubstratPublishStateSchema,
  }),
  /**
   * Pin the app to `workspace` on its first publish, then `substrat push
   * --promote prod`. A promotion that needs a person stops as `waiting`.
   */
  publish: defineContract({
    channel: "substrat:publish",
    input: z.object({
      appId: z.number(),
      workspace: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
      /** The app's slug, chosen by the user before its first publish. */
      slug: z.string().regex(SUBSTRAT_SLUG).optional(),
    }),
    output: SubstratPublishResultSchema,
  }),
  /**
   * The user's acknowledgement of the waiting version's diff, as they read
   * it: refused when the waiting version or its diff changed since.
   */
  acknowledge: defineContract({
    channel: "substrat:acknowledge",
    input: z.object({
      appId: z.number(),
      versionId: z.string().min(1),
      review: z.string().min(1),
    }),
    output: SubstratPublishResultSchema,
  }),
} as const;

// =============================================================================
// Substrat Client
// =============================================================================

export const substratClient = createClient(substratContracts);
