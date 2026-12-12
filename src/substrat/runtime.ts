import fs from "node:fs/promises";
import path from "node:path";
import { DyadError, DyadErrorKind } from "@/errors/dyad_error";
import { spawnStreaming } from "@/ipc/utils/spawn_streaming";
import { ensurePnpmAllowBuildsConfigured } from "@/ipc/utils/socket_firewall";
import { isVersionAtLeast } from "@/shared/version_utils";

/**
 * Wrangler, which `substrat serve` runs the app's worker with, refuses older
 * Node versions. Dyad itself accepts system Node from 20.0, so check first and
 * say so plainly instead of surfacing wrangler's startup error.
 */
export const SUBSTRAT_MINIMUM_NODE_VERSION = "22.19.0";

/**
 * Substrat publishes several releases a day and a fresh scaffold depends on
 * versions only hours old (0.x carets pin the minor), so Dyad's one-day
 * release-age policy would refuse every new app's install. These packages
 * are excluded from it; everything else in the app keeps the policy.
 */
export const SUBSTRAT_RELEASE_AGE_EXCLUDES = [
  "@substrat-run/*",
  "create-substrat",
] as const;

const RELEASE_AGE_EXCLUDE_KEY = "minimumReleaseAgeExclude";

/**
 * The scaffold reads its ports from the environment (`PORT` for the API,
 * `ISSUER_PORT` for the dev OIDC issuer); its dev script takes no `--port`,
 * and `pnpm run dev --port N` would hand the flag to `concurrently`.
 */
export function getSubstratDevEnv({
  apiPort,
  issuerPort,
}: {
  apiPort: number;
  issuerPort: number;
}): Record<string, string> {
  return {
    PORT: String(apiPort),
    ISSUER_PORT: String(issuerPort),
    // The dev script starts more pnpm processes (`concurrently "pnpm run
    // issuer" "pnpm run server"`), which see the project's `packageManager`
    // pin again. Dyad's `--config.pm-on-fail=ignore` doesn't reach them, and
    // pnpm 12 reads only the `pnpm_config_` spelling from the environment.
    pnpm_config_pm_on_fail: "ignore",
  };
}

/**
 * `substrat serve` announces the API as `<slug>: entry on :<port>, in workerd`.
 * The issuer's banner prints a `http://localhost:<port>` URL first, so the
 * generic dev-server URL detection would proxy the issuer instead of the app.
 */
export function parseSubstratReadyUrl(message: string): string | undefined {
  const match = /\bentry on :(\d{2,5})\b/.exec(message);
  return match ? `http://localhost:${match[1]}` : undefined;
}

/**
 * The scaffold's dev script runs the API beside the dev issuer under
 * `concurrently`, which keeps the issuer up when the API exits. The dev
 * process then never closes, and the preview waits for an API that is gone
 * until it times out. This spots `concurrently` reporting the API's failure,
 * e.g. `substrat serve` refusing a stale worker entry.
 */
export function isSubstratApiFailure(message: string): boolean {
  return /\bpnpm run server exited with code (?!0\b)\d+/.test(message);
}

function isTopLevelKeyLine(line: string): boolean {
  return /^[A-Za-z_"'][^:]*:/.test(line);
}

function unquoteYamlScalar(value: string): string {
  const trimmed = value.replace(/\s+#.*$/, "").trim();
  return trimmed.replace(/^(['"])(.*)\1$/, "$2");
}

/**
 * Ensure `pnpm-workspace.yaml` content excludes Substrat's packages from the
 * release-age policy. Existing entries and every other key are left alone.
 */
export function addSubstratReleaseAgeExcludes(content: string): string {
  const lines = content.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();

  const keyIndex = lines.findIndex((line) =>
    new RegExp(`^${RELEASE_AGE_EXCLUDE_KEY}:\\s*(#.*)?$`).test(line),
  );

  if (keyIndex === -1) {
    lines.push(
      `${RELEASE_AGE_EXCLUDE_KEY}:`,
      ...SUBSTRAT_RELEASE_AGE_EXCLUDES.map((pkg) => `  - "${pkg}"`),
    );
    return `${lines.join("\n")}\n`;
  }

  let end = keyIndex + 1;
  const existing = new Set<string>();
  while (end < lines.length && !isTopLevelKeyLine(lines[end])) {
    const item = /^\s*-\s*(.+)$/.exec(lines[end]);
    if (item) existing.add(unquoteYamlScalar(item[1]));
    end++;
  }
  const missing = SUBSTRAT_RELEASE_AGE_EXCLUDES.filter(
    (pkg) => !existing.has(pkg),
  );
  if (missing.length === 0) return `${lines.join("\n")}\n`;
  lines.splice(end, 0, ...missing.map((pkg) => `  - "${pkg}"`));
  return `${lines.join("\n")}\n`;
}

/**
 * Apply Dyad's pnpm build/release-age policy to the app, then exclude
 * Substrat's packages from the release-age part of it. Returns the packages
 * whose build scripts were newly allowed, for the install command's rebuild.
 */
export async function ensureSubstratPnpmWorkspace(
  appPath: string,
): Promise<{ promotedPackages: string[] }> {
  const { promotedPackages } = await ensurePnpmAllowBuildsConfigured({
    appPath,
  });
  const configPath = path.join(appPath, "pnpm-workspace.yaml");
  let current = "";
  try {
    current = await fs.readFile(configPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const next = addSubstratReleaseAgeExcludes(current);
  if (next !== current) await fs.writeFile(configPath, next, "utf8");
  return { promotedPackages };
}

/** Refuse to start a Substrat app on a Node its dev servers can't run on. */
export async function assertSubstratNodeVersion({
  cwd,
  env,
}: {
  cwd: string;
  env: NodeJS.ProcessEnv;
}): Promise<void> {
  let version: string | undefined;
  try {
    const result = await spawnStreaming({
      command: "node",
      args: ["--version"],
      cwd,
      env,
      timeoutMs: 15_000,
    });
    if (result.code === 0) version = result.stdout.trim().replace(/^v/, "");
  } catch {
    // Reported below as "not found".
  }
  if (!version) {
    throw new DyadError(
      "Substrat apps need Node.js, and Dyad couldn't run it. Install Node.js 22.19 or newer, or turn on Dyad's managed Node.js in Settings.",
      DyadErrorKind.Precondition,
    );
  }
  if (!isVersionAtLeast(version, SUBSTRAT_MINIMUM_NODE_VERSION)) {
    throw new DyadError(
      `Substrat apps need Node.js ${SUBSTRAT_MINIMUM_NODE_VERSION} or newer, but this app would run on ${version}. Update Node.js, or turn on Dyad's managed Node.js in Settings.`,
      DyadErrorKind.Precondition,
    );
  }
}
