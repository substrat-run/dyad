/**
 * The commit whose model the user last approved. `substrat plan` diffs
 * against the merge base of `--base`, and Dyad commits every turn, so
 * diffing against `main` would show an empty delta; this ref is the base
 * instead. A new app starts out approved as scaffolded.
 */
export const SUBSTRAT_APPROVED_REF = "refs/substrat/approved";

/**
 * Where Dyad records the commit each pushed version was built from:
 * `refs/substrat/versions/<versionId>`. Substrat keeps no source identity
 * for a version, so this is how Dyad tells what changed since one.
 */
export const SUBSTRAT_VERSION_REF_PREFIX = "refs/substrat/versions/";

/** A Substrat version id, safe to use in a ref name. */
export const SUBSTRAT_VERSION_ID = /^[0-9A-Za-z]{1,64}$/;

export function substratVersionRef(versionId: string): string {
  return `${SUBSTRAT_VERSION_REF_PREFIX}${versionId}`;
}

/** Points at the version ref Dyad recorded last: what it last published. */
export const SUBSTRAT_PUBLISHED_REF = "refs/substrat/published";
