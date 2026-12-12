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

/** The app installed in its workspace, from `substrat dashboard apps`. */
export const SubstratInstallSchema = z.object({
  /** The install's scope, which the dashboard's app pages are keyed by. */
  scopeId: z.string(),
  name: z.string(),
  /** The install's page in the dashboard. */
  dashboardUrl: z.string().nullable(),
  /** Where its settings are edited in the dashboard. */
  settingsUrl: z.string().nullable(),
});
export type SubstratInstall = z.infer<typeof SubstratInstallSchema>;

/**
 * A setting the app declares (`substrat.envSpec`), and whether the install
 * has a value for it. A secret's value never leaves the platform.
 */
export const SubstratSettingSchema = z.object({
  key: z.string(),
  label: z.string().nullable(),
  description: z.string().nullable(),
  group: z.string().nullable(),
  required: z.boolean(),
  secret: z.boolean(),
  set: z.boolean(),
  /** The value, for a setting that isn't secret. */
  value: z.string().nullable(),
});
export type SubstratSetting = z.infer<typeof SubstratSettingSchema>;

/** A hostname the install answers on, from `substrat hostnames`. */
export const SubstratHostnameSchema = z.object({
  hostname: z.string(),
  surface: z.string(),
  /** `active`, or e.g. `verifying` while a custom domain's DNS is checked. */
  status: z.string(),
  canonical: z.boolean(),
  /** Whether it is the user's own domain rather than one Substrat minted. */
  custom: z.boolean(),
});
export type SubstratHostname = z.infer<typeof SubstratHostnameSchema>;

/** A fully qualified domain name, e.g. `todo.example.com`. */
export const SUBSTRAT_DOMAIN =
  /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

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
  /** The workspace's install page in the dashboard, which lists this app. */
  installUrl: z.string().nullable(),
  /** The app installed in its workspace, once it is. */
  install: SubstratInstallSchema.nullable(),
  /**
   * The name the install page lists the app under, while it isn't installed:
   * the dashboard shows names, not slugs.
   */
  catalogName: z.string().nullable(),
  /** The settings the installed app declares. */
  settings: z.array(SubstratSettingSchema),
  /** The hostnames the installed app answers on. */
  hostnames: z.array(SubstratHostnameSchema),
});
export type SubstratPublishState = z.infer<typeof SubstratPublishStateSchema>;

/**
 * What the app has that a published version doesn't: the commits since the
 * one it was built from, and edits not committed yet.
 */
export const SubstratPublishChangesSchema = z.object({
  /** The version compared against. */
  versionId: z.string().nullable(),
  /**
   * Whether Dyad knows the commit the version was built from: only for
   * versions it published itself.
   */
  known: z.boolean(),
  /** The newest commits since, newest first. */
  commits: z.array(z.object({ hash: z.string(), subject: z.string() })),
  /** How many more commits there are than `commits` lists. */
  moreCommits: z.number(),
  /** Whether there are edits not committed yet. */
  uncommitted: z.boolean(),
});
export type SubstratPublishChanges = z.infer<
  typeof SubstratPublishChangesSchema
>;

/** What a domain action did: the CLI's output, and the state after it. */
export const SubstratDomainResultSchema = z.object({
  ok: z.boolean(),
  output: z.string(),
  state: SubstratPublishStateSchema,
});
export type SubstratDomainResult = z.infer<typeof SubstratDomainResultSchema>;

export const SubstratPublishResultSchema = z.object({
  outcome: z.enum(["published", "waiting", "failed"]),
  /** The CLI's output, for when it failed. */
  output: z.string(),
  state: SubstratPublishStateSchema,
});
export type SubstratPublishResult = z.infer<typeof SubstratPublishResultSchema>;

/** `owner/repo` on GitHub, as Substrat records where a version came from. */
export const GITHUB_REPO = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;

/** One app a workspace has published to Substrat. */
export const SubstratProjectSchema = z.object({
  workspace: z.string(),
  slug: z.string(),
  name: z.string(),
  /** The newest version pushed, e.g. `0.0.5`. */
  version: z.string().nullable(),
  /** When that version was pushed (ISO). */
  updatedAt: z.string().nullable(),
  /** The version installs of it run, when it differs from the newest. */
  liveVersion: z.string().nullable(),
  /**
   * The GitHub repository a version of it was last pushed from. Null when
   * its source lives only in Substrat, which Dyad can't download yet.
   */
  gitRepo: z.string().regex(GITHUB_REPO).nullable(),
  /** The Dyad app that already holds it. */
  dyadAppId: z.number().nullable(),
});
export type SubstratProject = z.infer<typeof SubstratProjectSchema>;

export const SubstratProjectWorkspaceSchema = SubstratWorkspaceSchema.extend({
  /** Why its apps couldn't be read. */
  error: z.string().nullable(),
  projects: z.array(SubstratProjectSchema),
});
export type SubstratProjectWorkspace = z.infer<
  typeof SubstratProjectWorkspaceSchema
>;

/** Every app the signed-in account's workspaces have on Substrat. */
export const SubstratProjectListSchema = z.object({
  signedIn: z.boolean(),
  account: z.string().nullable(),
  /** Why the session couldn't be read, e.g. it expired. */
  error: z.string().nullable(),
  workspaces: z.array(SubstratProjectWorkspaceSchema),
});
export type SubstratProjectList = z.infer<typeof SubstratProjectListSchema>;

export const ImportSubstratProjectInputSchema = z.object({
  workspace: z.string().min(1),
  slug: z.string().regex(SUBSTRAT_SLUG),
  name: z.string().trim().min(1).max(200),
  gitRepo: z.string().regex(GITHUB_REPO),
});
export type ImportSubstratProjectInput = z.infer<
  typeof ImportSubstratProjectInputSchema
>;

export const substratContracts = {
  /** The apps on Substrat, and which of them Dyad already has. */
  listProjects: defineContract({
    channel: "substrat:list-projects",
    input: z.void(),
    output: SubstratProjectListSchema,
  }),
  /** `substrat login` without an app, for the project list. */
  signInForProjects: defineContract({
    channel: "substrat:sign-in-for-projects",
    input: z.void(),
    output: SubstratProjectListSchema,
  }),
  /**
   * Clone an app on Substrat from the GitHub repository it was pushed from,
   * as a new Dyad app.
   */
  importProject: defineContract({
    channel: "substrat:import-project",
    input: ImportSubstratProjectInputSchema,
    output: z.object({ appId: z.number(), chatId: z.number() }),
    invalidates: () => [
      { family: "apps" },
      { family: "chats" },
      { family: "app-name" },
    ],
  }),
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
  /**
   * What the app has that `versionId` (else the last version Dyad
   * published) doesn't. Local: it reads the app's git history only.
   */
  getPublishChanges: defineContract({
    channel: "substrat:get-publish-changes",
    input: z.object({
      appId: z.number(),
      versionId: z
        .string()
        .regex(/^[0-9A-Za-z]{1,64}$/)
        .optional(),
    }),
    output: SubstratPublishChangesSchema,
  }),
  /**
   * Point the user's own domain at the installed app. It stays pending
   * until the DNS records the output lists are published.
   */
  addDomain: defineContract({
    channel: "substrat:add-domain",
    input: z.object({
      appId: z.number(),
      domain: z.string().regex(SUBSTRAT_DOMAIN),
    }),
    output: SubstratDomainResultSchema,
  }),
  /** Check a custom domain's DNS again, and list records still missing. */
  checkDomain: defineContract({
    channel: "substrat:check-domain",
    input: z.object({
      appId: z.number(),
      hostname: z.string().regex(SUBSTRAT_DOMAIN),
    }),
    output: SubstratDomainResultSchema,
  }),
  /** Stop the installed app answering on one of the user's own domains. */
  removeDomain: defineContract({
    channel: "substrat:remove-domain",
    input: z.object({
      appId: z.number(),
      hostname: z.string().regex(SUBSTRAT_DOMAIN),
    }),
    output: SubstratDomainResultSchema,
  }),
} as const;

// =============================================================================
// Substrat Client
// =============================================================================

export const substratClient = createClient(substratContracts);
