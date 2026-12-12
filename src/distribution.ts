import path from "node:path";
import type { App } from "electron";

declare const __DYAD_DISTRIBUTION__: string | undefined;

/**
 * Which build this is: `substrat` for this fork's builds handed to people
 * (`DYAD_DISTRIBUTION=substrat` at build time, see forge.config.ts), empty for
 * Dyad's own.
 */
export const DYAD_DISTRIBUTION =
  typeof __DYAD_DISTRIBUTION__ === "string" ? __DYAD_DISTRIBUTION__ : "";

export const isSubstratDistribution = DYAD_DISTRIBUTION === "substrat";

/** The app's name, and its data folder's, in a Substrat build. */
export const SUBSTRAT_DISTRIBUTION_NAME = "Dyad Substrat";

/**
 * A Substrat build keeps its settings, database and logs apart from any Dyad
 * on the same machine: its database has columns Dyad's doesn't. Runs before
 * anything reads a path.
 */
export function useDistributionIdentity(app: App): void {
  if (!isSubstratDistribution) return;
  app.setName(SUBSTRAT_DISTRIBUTION_NAME);
  app.setPath(
    "userData",
    path.join(app.getPath("appData"), SUBSTRAT_DISTRIBUTION_NAME),
  );
}
