import { atom } from "jotai";

export const selectedAppIdAtom = atom<number | null>(null);
export type PreviewMode =
  | "preview"
  | "code"
  | "problems"
  | "configure"
  | "publish"
  | "security"
  | "tests"
  | "plan"
  // A Substrat app's design: concept, model, permissions and the delta.
  | "spec";

export const previewModeAtom = atom<PreviewMode>("preview");
