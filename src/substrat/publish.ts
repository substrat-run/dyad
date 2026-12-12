import fs from "node:fs/promises";
import path from "node:path";
import log from "electron-log";
import { DyadError, DyadErrorKind } from "@/errors/dyad_error";
import { execGit, gitCommit } from "@/ipc/utils/git_utils";
import {
  SUBSTRAT_DOMAIN,
  SUBSTRAT_SLUG,
  substratSlugFrom,
  type SubstratDomainResult,
  type SubstratHostname,
  type SubstratInstall,
  type SubstratPublishChanges,
  type SubstratPublishResult,
  type SubstratPublishState,
  type SubstratReview,
  type SubstratSetting,
  type SubstratWorkspace,
} from "@/ipc/types/substrat";
import { runSubstratCli } from "./cli";
import {
  SUBSTRAT_PUBLISHED_REF,
  SUBSTRAT_VERSION_ID,
  SUBSTRAT_VERSION_REF_PREFIX,
  substratVersionRef,
} from "./refs";

const logger = log.scope("substrat_publish");

/** A push builds on the platform, then follows the build until it is live. */
const PUSH_TIMEOUT_MS = 15 * 60_000;
/** `substrat login` waits five minutes for the browser's callback. */
const LOGIN_TIMEOUT_MS = 6 * 60_000;
/** The files `substrat entry` and the workspace pin change. */
const PUBLISH_FILES = ["package.json", "src/worker.generated.ts"];
/** Where the app's module declares its entitlement key. */
const MANIFEST_FILE = "src/manifest.ts";
/** Where the app lists the keys its workspace must hold. */
const PROVISION_FILE = "src/provision.ts";
/** The module's `entitlementKey: '<key>',` line. */
const ENTITLEMENT_KEY = /^([ \t]*entitlementKey: )'([a-z0-9-]+)',/m;
/** `ENTITLEMENT_KEYS = [ … ]` in `src/provision.ts`. */
const ENTITLEMENT_KEYS = /(ENTITLEMENT_KEYS = \[)([^\]]*)(\])/;
/** The key Dyad's starter declared before it was the app's slug. */
const STARTER_KEY = "app";
/** The page Dyad's starter writes, which reads the session itself. */
const STARTER_PAGE = "app/src/App.tsx";
/** The starter page's call to the platform's session route. */
const SESSION_CALL =
  /^([ \t]*)fetch\('\/api\/me', \{ credentials: 'same-origin' \}\)\n([ \t]*)\.then/m;
const SESSION_CALL_REASON =
  "/api/me is the platform's session route, not an operation of this app, so the generated client has no method for it";

/** The flags `substrat promote` takes to acknowledge a diff. */
const ACK_FLAG = /^--ack-[a-z]+(?:-[a-z]+)*$/;

function outputOf(result: { stdout: string; stderr: string }): string {
  return [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
}

/** The control plane `substrat login --list` marks as the one in use. */
export function parseLoginList(output: string): string | null {
  for (const line of output.split("\n")) {
    const match = /^\*\s+(https?:\/\/\S+)/.exec(line.trim());
    if (match) return match[1];
  }
  return null;
}

/** `substrat whoami`: who is signed in, and their workspaces. */
export function parseWhoami(
  output: string,
): { account: string; workspaces: SubstratWorkspace[] } | null {
  const account = /^signed in as (.+)$/m.exec(output)?.[1]?.trim();
  if (!account) return null;
  const workspaces: SubstratWorkspace[] = [];
  for (const line of output.split("\n")) {
    const match = /^\s+(.+?)\s+\[([^\]\s]+)\]\s*$/.exec(line);
    if (match) workspaces.push({ name: match[1], id: match[2] });
  }
  return { account, workspaces };
}

/**
 * The dashboard of a control plane: `console.substrat.net/api` is served
 * at `app.substrat.net`, which is where an app is installed.
 */
export function dashboardUrlFor(controlPlane: string | null): string | null {
  if (!controlPlane) return null;
  try {
    const url = new URL(controlPlane);
    if (!url.hostname.startsWith("console.")) return null;
    return `${url.protocol}//app.${url.hostname.slice("console.".length)}`;
  } catch {
    return null;
  }
}

/** The JSON object a `--json` command printed, ignoring any log lines. */
export function parseJsonOutput(output: string): unknown {
  const start = output.indexOf("{");
  const end = output.lastIndexOf("}");
  if (start < 0 || end < start) return null;
  try {
    return JSON.parse(output.slice(start, end + 1));
  } catch {
    return null;
  }
}

/** The JSON array a command printed, ignoring any log lines before it. */
export function parseJsonArray(output: string): unknown[] | null {
  const start = output.indexOf("[");
  const end = output.lastIndexOf("]");
  if (start < 0 || end < start) return null;
  try {
    const parsed = JSON.parse(output.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * The name the install page lists the app under, from `substrat dashboard
 * catalog`: the dashboard shows names, not slugs, and a workspace's own apps
 * can look alike.
 */
export function parseCatalogName(
  output: string,
  { workspace, slug }: { workspace: string; slug: string },
): string | null {
  const entry = parseJsonArray(output)?.find(
    (candidate) =>
      (candidate as { slug?: unknown } | null)?.slug === `${workspace}/${slug}`,
  ) as { name?: unknown } | undefined;
  return typeof entry?.name === "string" && entry.name.trim()
    ? entry.name.trim()
    : null;
}

interface StatusJson {
  prod?: { versionId?: string; version?: string } | null;
  waiting?: { versionId?: string; version?: string } | null;
}

interface ReviewJson {
  incoming?: { versionId?: string; version?: string };
  needs?: unknown;
  review?: unknown;
  text?: unknown;
}

/**
 * The diff without its closing instruction to run `substrat promote … --ack-*`:
 * in Dyad the person acknowledges with a button, never a command.
 */
export function withoutAckCommand(text: string): string {
  return text.replace(/\n\s*a promote needs [\s\S]*$/, "").trimEnd();
}

/** `substrat promote --review-only --json`, as the card shows it. */
export function parseReview(json: unknown): SubstratReview | null {
  const review = json as ReviewJson | null;
  if (
    !review?.incoming?.versionId ||
    typeof review.review !== "string" ||
    typeof review.text !== "string" ||
    !Array.isArray(review.needs)
  ) {
    return null;
  }
  const needs = review.needs.filter(
    (flag): flag is string => typeof flag === "string" && ACK_FLAG.test(flag),
  );
  if (needs.length !== review.needs.length) return null;
  return {
    versionId: review.incoming.versionId,
    version: review.incoming.version ?? "",
    text: withoutAckCommand(review.text),
    needs,
    review: review.review,
  };
}

/** A dashboard page of `workspace`, e.g. `/apps/new`. */
export function dashboardPage(
  dashboardUrl: string | null,
  workspace: string,
  page: string,
): string | null {
  return dashboardUrl
    ? `${dashboardUrl}/${encodeURIComponent(workspace)}${page}`
    : null;
}

/**
 * The app's active install in `workspace`, from `substrat dashboard apps`:
 * archived and removed installs don't count.
 */
export function parseInstall(
  json: unknown,
  { workspace, slug }: { workspace: string; slug: string },
  dashboardUrl: string | null,
): { install: SubstratInstall; url: string | null } | null {
  const entries = (json as { entries?: unknown } | null)?.entries;
  if (!Array.isArray(entries)) return null;
  const entry = entries.find((candidate) => {
    const row = candidate as { vertical_slug?: unknown; status?: unknown };
    return (
      row?.vertical_slug === `${workspace}/${slug}` && row.status === "active"
    );
  }) as
    | { app_scope_id?: unknown; name?: unknown; hostname?: unknown }
    | undefined;
  if (!entry || typeof entry.app_scope_id !== "string") return null;
  const app = `/apps/${encodeURIComponent(entry.app_scope_id)}`;
  return {
    install: {
      scopeId: entry.app_scope_id,
      name: typeof entry.name === "string" ? entry.name : slug,
      dashboardUrl: dashboardPage(dashboardUrl, workspace, `${app}/overview`),
      settingsUrl: dashboardPage(dashboardUrl, workspace, `${app}/settings`),
    },
    url:
      typeof entry.hostname === "string" && entry.hostname
        ? `https://${entry.hostname}`
        : null,
  };
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

/**
 * The settings an install declares and which have values, from `substrat
 * dashboard apps/<scope>/env`. The platform never returns a secret's value;
 * Dyad doesn't keep one even if it did.
 */
export function parseSettings(json: unknown): SubstratSetting[] {
  const body = json as { spec?: unknown; values?: unknown } | null;
  const spec = Array.isArray(body?.spec) ? body.spec : [];
  const values = new Map<string, Record<string, unknown>>();
  for (const row of Array.isArray(body?.values) ? body.values : []) {
    const value = row as Record<string, unknown> | null;
    if (typeof value?.key === "string") values.set(value.key, value);
  }
  const settings: SubstratSetting[] = [];
  for (const row of spec) {
    const field = row as Record<string, unknown> | null;
    if (typeof field?.key !== "string") continue;
    const stored = values.get(field.key);
    const secret = field.secret === true || stored?.isSecret === true;
    const set =
      stored?.hasValue === true ||
      (typeof stored?.value === "string" && stored.value !== "");
    settings.push({
      key: field.key,
      label: stringOrNull(field.label),
      description: stringOrNull(field.description),
      group: stringOrNull(field.group),
      required: field.required === true,
      secret,
      set,
      value: secret || !set ? null : stringOrNull(stored?.value),
    });
  }
  return settings;
}

/** A hostname Substrat minted, rather than the user's own domain. */
function isPlatformHostname(hostname: string): boolean {
  return /\.substrat\.(?:run|net)$/.test(hostname);
}

/** One row of `substrat hostnames <slug>`: host, surface, status [*], scope. */
const HOSTNAME_ROW = /^(\S+\.\S+)\s+(\S+)\s+([a-z][a-z_-]*)( \*)?\s+(\S+)$/;

/** The hostnames of `scopeId`, from `substrat hostnames <slug>`. */
export function parseHostnames(
  output: string,
  scopeId: string,
): SubstratHostname[] {
  const hostnames: SubstratHostname[] = [];
  for (const line of output.split("\n")) {
    const match = HOSTNAME_ROW.exec(line.trim());
    if (!match || match[5] !== scopeId) continue;
    const hostname = match[1].toLowerCase();
    hostnames.push({
      hostname,
      surface: match[2],
      status: match[3],
      canonical: Boolean(match[4]),
      custom: !isPlatformHostname(hostname),
    });
  }
  return hostnames;
}

async function readPackageJson(
  appPath: string,
): Promise<Record<string, unknown>> {
  const text = await fs.readFile(path.join(appPath, "package.json"), "utf8");
  return JSON.parse(text) as Record<string, unknown>;
}

function substratField(pkg: Record<string, unknown>): Record<string, unknown> {
  const field = pkg.substrat;
  return field && typeof field === "object"
    ? (field as Record<string, unknown>)
    : {};
}

/**
 * The app's slug as `substrat push` reads it: `substrat.slug`, else the
 * package name's last segment without a `demo-` prefix.
 */
function slugOf(pkg: Record<string, unknown>): string | null {
  const explicit = substratField(pkg).slug;
  if (typeof explicit === "string") return explicit;
  const bare =
    typeof pkg.name === "string"
      ? (pkg.name.split("/").pop() ?? "").replace(/^demo-/, "")
      : "";
  return substratSlugFrom(bare);
}

export async function readPin(
  appPath: string,
): Promise<{ slug: string | null; workspace: string | null }> {
  const pkg = await readPackageJson(appPath);
  const substrat = substratField(pkg);
  return {
    slug: slugOf(pkg),
    workspace: typeof substrat.tenant === "string" ? substrat.tenant : null,
  };
}

async function readReview({
  appPath,
  slug,
  workspace,
  signal,
}: {
  appPath: string;
  slug: string;
  workspace: string;
  signal?: AbortSignal;
}): Promise<SubstratReview | null> {
  const result = await runSubstratCli({
    appPath,
    args: ["promote", slug, "--review-only", "--json", "--tenant", workspace],
    signal,
  });
  return parseReview(parseJsonOutput(result.stdout));
}

/** Who the CLI is signed in as, and where the app stands on Substrat. */
export async function readPublishState(
  appPath: string,
  signal?: AbortSignal,
): Promise<SubstratPublishState> {
  const { slug, workspace } = await readPin(appPath);
  const signedOut: SubstratPublishState = {
    signedIn: false,
    account: null,
    error: null,
    workspaces: [],
    workspace,
    slug,
    live: null,
    review: null,
    url: null,
    dashboardUrl: null,
    installUrl: null,
    install: null,
    catalogName: null,
    settings: [],
    hostnames: [],
  };

  const list = await runSubstratCli({
    appPath,
    args: ["login", "--list"],
    signal,
  });
  const controlPlane = parseLoginList(list.stdout);
  if (!controlPlane) return signedOut;
  const dashboardUrl = dashboardUrlFor(controlPlane);

  const whoamiResult = await runSubstratCli({
    appPath,
    args: ["whoami"],
    signal,
  });
  const whoami = parseWhoami(whoamiResult.stdout);
  if (whoamiResult.code !== 0 || !whoami) {
    return {
      ...signedOut,
      dashboardUrl,
      error: outputOf(whoamiResult) || "The Substrat session has expired.",
    };
  }

  const state: SubstratPublishState = {
    ...signedOut,
    signedIn: true,
    account: whoami.account,
    workspaces: whoami.workspaces,
    dashboardUrl,
  };
  if (!slug || !workspace) return state;
  state.installUrl = dashboardPage(dashboardUrl, workspace, "/apps/new");

  const [status, apps] = await Promise.all([
    runSubstratCli({
      appPath,
      args: ["status", slug, "--json", "--tenant", workspace],
      signal,
    }),
    runSubstratCli({
      appPath,
      args: ["dashboard", "apps", "--tenant", workspace],
      signal,
    }),
  ]);
  // Before the first push the slug doesn't exist yet: no status at all.
  const statusJson =
    status.code === 0 ? (parseJsonOutput(status.stdout) as StatusJson) : null;
  const prod = statusJson?.prod;
  state.live =
    prod?.versionId && prod.version
      ? { versionId: prod.versionId, version: prod.version }
      : null;
  const installed =
    apps.code === 0
      ? parseInstall(
          parseJsonOutput(apps.stdout),
          { workspace, slug },
          dashboardUrl,
        )
      : null;
  state.install = installed?.install ?? null;
  state.url = installed?.url ?? null;
  const [review, settings, hostnames, catalogName] = await Promise.all([
    statusJson?.waiting?.versionId
      ? readReview({ appPath, slug, workspace, signal })
      : null,
    installed
      ? readSettings({
          appPath,
          workspace,
          scopeId: installed.install.scopeId,
          signal,
        })
      : [],
    installed
      ? readHostnames({
          appPath,
          workspace,
          slug,
          scopeId: installed.install.scopeId,
          signal,
        })
      : [],
    installed || !state.live
      ? null
      : readCatalogName({ appPath, workspace, slug, signal }),
  ]);
  state.catalogName = catalogName;
  state.review = review;
  state.settings = settings;
  state.hostnames = hostnames;
  return state;
}

/** The app's name on the install page; null when it can't be read. */
async function readCatalogName({
  appPath,
  workspace,
  slug,
  signal,
}: {
  appPath: string;
  workspace: string;
  slug: string;
  signal?: AbortSignal;
}): Promise<string | null> {
  const result = await runSubstratCli({
    appPath,
    args: ["dashboard", "catalog", "--tenant", workspace],
    signal,
  });
  return result.code === 0
    ? parseCatalogName(result.stdout, { workspace, slug })
    : null;
}

/** The install's settings; none when they can't be read. */
async function readSettings({
  appPath,
  workspace,
  scopeId,
  signal,
}: {
  appPath: string;
  workspace: string;
  scopeId: string;
  signal?: AbortSignal;
}): Promise<SubstratSetting[]> {
  const result = await runSubstratCli({
    appPath,
    args: [
      "dashboard",
      `apps/${encodeURIComponent(scopeId)}/env`,
      "--tenant",
      workspace,
    ],
    signal,
  });
  return result.code === 0 ? parseSettings(parseJsonOutput(result.stdout)) : [];
}

/** The install's hostnames; none when they can't be read. */
async function readHostnames({
  appPath,
  workspace,
  slug,
  scopeId,
  signal,
}: {
  appPath: string;
  workspace: string;
  slug: string;
  scopeId: string;
  signal?: AbortSignal;
}): Promise<SubstratHostname[]> {
  const result = await runSubstratCli({
    appPath,
    args: ["hostnames", slug, "--tenant", workspace],
    signal,
  });
  return result.code === 0 ? parseHostnames(result.stdout, scopeId) : [];
}

/** `substrat login`: it opens the browser itself and waits for it. */
export async function signInToSubstrat(
  appPath: string,
  signal?: AbortSignal,
): Promise<SubstratPublishState> {
  const result = await runSubstratCli({
    appPath,
    args: ["login"],
    signal,
    timeoutMs: LOGIN_TIMEOUT_MS,
  });
  if (result.code !== 0) {
    throw new DyadError(
      `Signing in to Substrat failed. ${outputOf(result)}`.trim(),
      DyadErrorKind.External,
    );
  }
  return readPublishState(appPath, signal);
}

/**
 * Pin the app to `workspace` (only while it has none: the first push of a
 * slug claims it for that workspace), bring the worker entry up to date and
 * commit both, as `substrat push` builds what is committed.
 */
export async function preparePublish({
  appPath,
  workspace,
  slug: requestedSlug,
  signal,
}: {
  appPath: string;
  workspace: string;
  /** The slug the user chose; only before the first publish. */
  slug?: string;
  signal?: AbortSignal;
}): Promise<{ slug: string }> {
  const pkg = await readPackageJson(appPath);
  const substrat = substratField(pkg);
  const pinned = typeof substrat.tenant === "string" ? substrat.tenant : null;
  if (pinned && pinned !== workspace) {
    throw new DyadError(
      `This app publishes to the workspace ${pinned}. It can't move to ${workspace} from Dyad.`,
      DyadErrorKind.Precondition,
    );
  }
  const current = slugOf(pkg);
  if (pinned && requestedSlug && requestedSlug !== current) {
    throw new DyadError(
      `This app is published as ${current}. Its name can't change from Dyad.`,
      DyadErrorKind.Precondition,
    );
  }
  const slug = pinned ? current : (requestedSlug ?? current);
  if (!slug || !SUBSTRAT_SLUG.test(slug)) {
    throw new DyadError(
      "Choose a name for the app on Substrat: lowercase letters, digits and dashes.",
      DyadErrorKind.Validation,
    );
  }
  if (!pinned) {
    // The first push claims the slug in this workspace: pin both, so a
    // later rename of the package can't publish it as another app.
    pkg.substrat = { ...substrat, slug, tenant: workspace };
    await fs.writeFile(
      path.join(appPath, "package.json"),
      `${JSON.stringify(pkg, null, 2)}\n`,
    );
  }

  const keyFiles = (await useSlugAsEntitlementKey(appPath, slug))
    ? [MANIFEST_FILE, PROVISION_FILE]
    : [];
  const entry = await runSubstratCli({ appPath, args: ["entry"], signal });
  if (entry.code !== 0) {
    throw new DyadError(
      `\`substrat entry\` failed, so the app can't be published.\n\n${outputOf(entry)}`,
      DyadErrorKind.Precondition,
    );
  }
  const files = [
    ...PUBLISH_FILES,
    ...keyFiles,
    ...((await allowStarterSessionCall(appPath)) ? [STARTER_PAGE] : []),
  ];
  const changed = await execGit(
    ["status", "--porcelain", "--", ...files],
    appPath,
  );
  if (changed.exitCode === 0 && changed.stdout.trim()) {
    await gitCommit({
      path: appPath,
      message: pinned
        ? "Prepare the app for publishing"
        : `Publish to the Substrat workspace ${workspace}`,
      paths: files,
    });
  }
  return { slug };
}

/**
 * The module's entitlement key set to the app's slug, in both files that
 * name it. Installing an app grants its workspace exactly the app's slug,
 * and an app may declare no other key of its own, so a module gated on any
 * other key (Dyad's starter once used `app`) refuses every operation with
 * "tenant does not hold". Null when the key already is the slug, or the
 * files don't have the starter's shape.
 */
export function withEntitlementKey(
  { manifest, provision }: { manifest: string; provision: string },
  slug: string,
): { manifest: string; provision: string } | null {
  const declared = ENTITLEMENT_KEY.exec(manifest);
  const listed = ENTITLEMENT_KEYS.exec(provision);
  if (!declared || !listed) return null;
  // The manifest's old key, and the one older starters shipped, wherever
  // they are left: an edit may have put either back in one file only.
  const stale = new Set([`'${declared[2]}'`, `'${STARTER_KEY}'`, `'${slug}'`]);
  const keys = listed[2]
    .split(",")
    .map((key) => key.trim())
    .filter((key) => key && !stale.has(key));
  const updated = {
    manifest: manifest.replace(ENTITLEMENT_KEY, `$1'${slug}',`),
    provision: provision.replace(
      ENTITLEMENT_KEYS,
      `$1${[...keys, `'${slug}'`].join(", ")}$3`,
    ),
  };
  return updated.manifest === manifest && updated.provision === provision
    ? null
    : updated;
}

/** Gate the app's module on its slug, if it isn't yet. */
async function useSlugAsEntitlementKey(
  appPath: string,
  slug: string,
): Promise<boolean> {
  const manifestPath = path.join(appPath, MANIFEST_FILE);
  const provisionPath = path.join(appPath, PROVISION_FILE);
  let files: { manifest: string; provision: string };
  try {
    files = {
      manifest: await fs.readFile(manifestPath, "utf8"),
      provision: await fs.readFile(provisionPath, "utf8"),
    };
  } catch {
    return false;
  }
  const updated = withEntitlementKey(files, slug);
  if (!updated) return false;
  await fs.writeFile(manifestPath, updated.manifest);
  await fs.writeFile(provisionPath, updated.provision);
  logger.info(`Gated the app's module on its slug ${slug}`);
  return true;
}

/**
 * The starter page with its `/api/me` call marked as allowed: the
 * platform's boundary-lint (R14) refuses a hand-written call to `/api…`,
 * and apps started before Dyad's starter marked it can't be published.
 * Null when the page has no unmarked call of the starter's.
 */
export function withAllowedSessionCall(source: string): string | null {
  const match = SESSION_CALL.exec(source);
  if (!match) return null;
  const previousLine = source.slice(0, match.index).trimEnd().split("\n").pop();
  if (previousLine?.includes("boundary-lint-allow R14")) return null;
  const [call, indent, chainIndent] = match;
  const marked = [
    `${indent}// boundary-lint-allow R14 ${SESSION_CALL_REASON}`,
    call.slice(0, call.lastIndexOf("\n")),
    `${chainIndent}// boundary-lint-end R14`,
    `${chainIndent}.then`,
  ].join("\n");
  return (
    source.slice(0, match.index) +
    marked +
    source.slice(match.index + call.length)
  );
}

/** Mark the starter page's session call, if it isn't yet. */
async function allowStarterSessionCall(appPath: string): Promise<boolean> {
  const pagePath = path.join(appPath, STARTER_PAGE);
  let source: string;
  try {
    source = await fs.readFile(pagePath, "utf8");
  } catch {
    return false;
  }
  const marked = withAllowedSessionCall(source);
  if (marked === null) return false;
  await fs.writeFile(pagePath, marked);
  return true;
}

/** Whether a failed push stopped at a promotion that needs a person. */
export function waitsForAPerson(output: string): boolean {
  return /waiting for a person|acknowledge it explicitly/.test(output);
}

/** `substrat push --promote prod`, after `preparePublish`. */
export async function pushToSubstrat({
  appPath,
  workspace,
  signal,
}: {
  appPath: string;
  workspace: string;
  signal?: AbortSignal;
}): Promise<SubstratPublishResult> {
  const head = await headCommit(appPath);
  const push = await runSubstratCli({
    appPath,
    args: ["push", "--promote", "prod", "--tenant", workspace],
    signal,
    timeoutMs: PUSH_TIMEOUT_MS,
  });
  const output = outputOf(push);
  logger.info(`substrat push exited ${push.code}`);
  const state = await readPublishState(appPath, signal);
  const outcome =
    push.code === 0
      ? "published"
      : state.review && waitsForAPerson(output)
        ? "waiting"
        : "failed";
  const pushed =
    outcome === "published"
      ? state.live?.versionId
      : outcome === "waiting"
        ? state.review?.versionId
        : undefined;
  if (head && pushed) await recordPushedVersion(appPath, pushed, head);
  return { outcome, output, state };
}

async function headCommit(appPath: string): Promise<string | null> {
  const head = await execGit(["rev-parse", "--verify", "HEAD"], appPath);
  return head.exitCode === 0 ? head.stdout.trim() || null : null;
}

/**
 * Remember the commit `versionId` was built from (once: a version is
 * immutable), and that it is the version Dyad published last.
 */
async function recordPushedVersion(
  appPath: string,
  versionId: string,
  commit: string,
): Promise<void> {
  if (!SUBSTRAT_VERSION_ID.test(versionId)) return;
  const ref = substratVersionRef(versionId);
  const existing = await execGit(
    ["rev-parse", "--verify", "--quiet", ref],
    appPath,
  );
  if (existing.exitCode !== 0 || !existing.stdout.trim()) {
    // An empty old value: create the ref only if nothing else did meanwhile.
    await execGit(["update-ref", ref, commit, ""], appPath);
  }
  await execGit(["symbolic-ref", SUBSTRAT_PUBLISHED_REF, ref], appPath);
}

/** How many commits the Publish card lists. */
const LISTED_COMMITS = 5;

/**
 * What the app has that `versionId` (else the version Dyad last published)
 * doesn't: the commits since the one it was built from, and uncommitted
 * edits. `known` is false for a version Dyad didn't publish.
 */
export async function readPublishChanges(
  appPath: string,
  versionId?: string,
): Promise<SubstratPublishChanges> {
  const unknown = (id: string | null): SubstratPublishChanges => ({
    versionId: id,
    known: false,
    commits: [],
    moreCommits: 0,
    uncommitted: false,
  });
  let ref: string;
  let id: string;
  if (versionId) {
    if (!SUBSTRAT_VERSION_ID.test(versionId)) return unknown(versionId);
    ref = substratVersionRef(versionId);
    id = versionId;
  } else {
    // The version Dyad published last.
    const latest = await execGit(
      ["symbolic-ref", "--quiet", SUBSTRAT_PUBLISHED_REF],
      appPath,
    );
    ref = latest.exitCode === 0 ? latest.stdout.trim() : "";
    id = ref.slice(SUBSTRAT_VERSION_REF_PREFIX.length);
    if (!ref.startsWith(SUBSTRAT_VERSION_REF_PREFIX) || !id) {
      return unknown(null);
    }
  }
  const exists = await execGit(
    ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`],
    appPath,
  );
  if (exists.exitCode !== 0 || !exists.stdout.trim()) return unknown(id);

  const [log, count, status] = await Promise.all([
    execGit(
      [
        "log",
        `--max-count=${LISTED_COMMITS}`,
        "--format=%h%x09%s",
        `${ref}..HEAD`,
      ],
      appPath,
    ),
    execGit(["rev-list", "--count", `${ref}..HEAD`], appPath),
    execGit(["status", "--porcelain"], appPath),
  ]);
  const commits =
    log.exitCode === 0
      ? log.stdout
          .split("\n")
          .filter(Boolean)
          .map((line) => {
            const tab = line.indexOf("\t");
            return { hash: line.slice(0, tab), subject: line.slice(tab + 1) };
          })
      : [];
  const total = count.exitCode === 0 ? Number(count.stdout.trim()) || 0 : 0;
  return {
    versionId: id,
    known: true,
    commits,
    moreCommits: Math.max(0, total - commits.length),
    uncommitted: status.exitCode === 0 && status.stdout.trim() !== "",
  };
}

/**
 * Promote the waiting version with the `--ack-*` flags it needs: the user
 * read `review`'s diff and clicked to acknowledge it. Refused when the
 * waiting version or its diff is no longer the one they read.
 */
export async function acknowledgeSubstratPromotion({
  appPath,
  versionId,
  review,
  signal,
}: {
  appPath: string;
  versionId: string;
  review: string;
  signal?: AbortSignal;
}): Promise<SubstratPublishResult> {
  const { slug, workspace } = await readPin(appPath);
  if (!slug || !workspace) {
    throw new DyadError(
      "This app hasn't been published yet.",
      DyadErrorKind.Precondition,
    );
  }
  const current = await readReview({ appPath, slug, workspace, signal });
  if (
    !current ||
    current.versionId !== versionId ||
    current.review !== review
  ) {
    throw new DyadError(
      "What is waiting changed after you read it. Read the changes again.",
      DyadErrorKind.Conflict,
    );
  }
  const promote = await runSubstratCli({
    appPath,
    args: [
      "promote",
      slug,
      "--version",
      versionId,
      ...current.needs,
      "--review",
      review,
      "--tenant",
      workspace,
    ],
    signal,
  });
  const output = outputOf(promote);
  const state = await readPublishState(appPath, signal);
  return {
    outcome:
      promote.code === 0 ? "published" : state.review ? "waiting" : "failed",
    output,
    state,
  };
}

export type SubstratDomainAction =
  | { kind: "add"; domain: string }
  | { kind: "check"; hostname: string }
  | { kind: "remove"; hostname: string };

/**
 * Add, check or remove one of the user's own domains on the installed app,
 * on their click. A domain Substrat minted is never removed from here.
 */
export async function changeSubstratDomain({
  appPath,
  action,
  signal,
}: {
  appPath: string;
  action: SubstratDomainAction;
  signal?: AbortSignal;
}): Promise<SubstratDomainResult> {
  const before = await readPublishState(appPath, signal);
  const { slug, workspace, install } = before;
  if (!before.signedIn || !slug || !workspace || !install) {
    throw new DyadError(
      "Install the app in its workspace before adding a domain.",
      DyadErrorKind.Precondition,
    );
  }
  let args: string[];
  if (action.kind === "add") {
    const domain = action.domain.toLowerCase();
    if (!SUBSTRAT_DOMAIN.test(domain) || isPlatformHostname(domain)) {
      throw new DyadError(
        "Enter a domain you own, like todo.example.com.",
        DyadErrorKind.Validation,
      );
    }
    if (before.hostnames.some((h) => h.hostname === domain)) {
      throw new DyadError(
        `${domain} already points at this app.`,
        DyadErrorKind.Conflict,
      );
    }
    args = [
      "hostnames",
      "bind",
      slug,
      "--surface",
      "app",
      "--domain",
      domain,
      "--scope",
      install.scopeId,
    ];
  } else {
    const hostname = action.hostname.toLowerCase();
    const known = before.hostnames.find((h) => h.hostname === hostname);
    if (!known?.custom) {
      throw new DyadError(
        `${hostname} isn't one of this app's own domains.`,
        DyadErrorKind.Validation,
      );
    }
    args = [
      "hostnames",
      action.kind === "check" ? "verify" : "unbind",
      hostname,
    ];
  }
  const result = await runSubstratCli({
    appPath,
    args: [...args, "--tenant", workspace],
    signal,
  });
  logger.info(`substrat ${args.slice(0, 2).join(" ")} exited ${result.code}`);
  return {
    ok: result.code === 0,
    output: withoutAuthLine(outputOf(result)),
    state: await readPublishState(appPath, signal),
  };
}

/** The CLI's "authenticating with …" preamble says nothing to the user. */
export function withoutAuthLine(output: string): string {
  return output
    .split("\n")
    .filter((line) => !line.startsWith("authenticating with "))
    .join("\n")
    .trim();
}
