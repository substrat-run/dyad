import type { AppType, SubstratPhase } from "@/shared/templates";

/**
 * The files a design-phase turn may write: the design document and the
 * model's declaration (entities, operations, the emitted model, the manifest
 * that declares the permission keys, and the provisioning module that holds
 * the roles and grant shapes `PERMISSIONS.md` is emitted from). Handlers,
 * routes, screens and the seed wait for an approved design.
 */
export const SUBSTRAT_DESIGN_FILES = [
  "spec/concept.md",
  "src/entities.ts",
  "src/operations.ts",
  "src/model.ts",
  "src/manifest.ts",
  "src/provision.ts",
] as const;

const DESIGN_FILE_SET = new Set<string>(SUBSTRAT_DESIGN_FILES);

/** `path` as written by the agent, normalized for the allowlist. */
export function normalizeSubstratDesignPath(filePath: string): string {
  return filePath
    .trim()
    .replaceAll("\\", "/")
    .replace(/^(\.\/)+/, "");
}

export function isSubstratDesignFile(filePath: string): boolean {
  return DESIGN_FILE_SET.has(normalizeSubstratDesignPath(filePath));
}

/**
 * Whether a turn runs in a Substrat app's design phase. An app without a
 * phase (created before phases existed) is treated as past the design.
 */
export function isSubstratDesignPhase(ctx: {
  appType?: AppType | null;
  substratPhase?: SubstratPhase | null;
}): boolean {
  return ctx.appType === "substrat" && ctx.substratPhase === "design";
}

const REGION_PATTERN =
  /<!--\s*substrat:([a-z][a-z0-9-]*)\s*-->([\s\S]*?)<!--\s*\/substrat:\1\s*-->/g;

/** The generated regions of a concept document, by name. */
export function readGeneratedRegions(text: string): Map<string, string> {
  const regions = new Map<string, string>();
  for (const match of text.matchAll(REGION_PATTERN)) {
    regions.set(match[1], match[2].replaceAll("\r\n", "\n").trim());
  }
  return regions;
}

/**
 * Why `next` may not replace `previous` as `spec/concept.md`, or null when it
 * may. The regions between `<!-- substrat:… -->` markers belong to
 * `substrat concept sync`: they have to come through unchanged.
 */
export function generatedRegionViolation(
  previous: string,
  next: string,
): string | null {
  const before = readGeneratedRegions(previous);
  const after = readGeneratedRegions(next);
  const removed = [...before.keys()].filter((name) => !after.has(name));
  if (removed.length > 0) {
    return `The generated region${removed.length > 1 ? "s" : ""} ${removed
      .map((name) => `<!-- substrat:${name} -->`)
      .join(
        ", ",
      )} must stay in spec/concept.md, markers included. Keep them as they are.`;
  }
  const changed = [...before.keys()].filter(
    (name) => before.get(name) !== after.get(name),
  );
  if (changed.length > 0) {
    return `Don't edit between the <!-- substrat:${changed[0]} --> markers: \`substrat concept sync\` writes ${
      changed.length > 1 ? "those regions" : "that region"
    } from the model. Keep ${changed.length > 1 ? "them" : "it"} exactly as ${
      changed.length > 1 ? "they are" : "it is"
    }, change the model instead, and run substrat_plan to regenerate ${
      changed.length > 1 ? "them" : "it"
    }.`;
  }
  return null;
}
