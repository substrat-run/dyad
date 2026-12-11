/**
 * The commit whose model the user last approved. `substrat plan` diffs
 * against the merge base of `--base`, and Dyad commits every turn, so
 * diffing against `main` would show an empty delta; this ref is the base
 * instead. A new app starts out approved as scaffolded.
 */
export const SUBSTRAT_APPROVED_REF = "refs/substrat/approved";
