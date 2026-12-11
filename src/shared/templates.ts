export interface Template {
  id: string;
  title: string;
  description: string;
  imageUrl: string;
  githubUrl?: string;
  isOfficial: boolean;
  isExperimental?: boolean;
  requiresNeon?: boolean;
  /**
   * Set for templates that create an app of a non-default type. Such apps are
   * scaffolded by their own generator rather than copied from a repository,
   * and only the create-app flow sets the matching `apps.app_type`, so they
   * are never offered for in-place template swaps.
   */
  appType?: AppType;
}

/** Non-default app types. `null` in `apps.app_type` is an ordinary Dyad app. */
export const APP_TYPES = ["substrat"] as const;
export type AppType = (typeof APP_TYPES)[number];

/**
 * Where a Substrat app is in its life: `design` until the user approves the
 * design (the agent writes only the design document and the model), then
 * `build`.
 */
export const SUBSTRAT_PHASES = ["design", "build"] as const;
export type SubstratPhase = (typeof SUBSTRAT_PHASES)[number];

export function isAppType(value: unknown): value is AppType {
  return (
    typeof value === "string" &&
    (APP_TYPES as readonly string[]).includes(value)
  );
}

// API Template interface from the external API
export interface ApiTemplate {
  githubOrg: string;
  githubRepo: string;
  title: string;
  description: string;
  imageUrl: string;
}

export const DEFAULT_TEMPLATE_ID = "react";
export const DEFAULT_TEMPLATE = {
  id: "react",
  title: "React.js Template",
  description: "Uses React.js, Vite, Shadcn, Tailwind and TypeScript.",
  imageUrl:
    "https://github.com/user-attachments/assets/5b700eab-b28c-498e-96de-8649b14c16d9",
  isOfficial: true,
};

const PORTAL_MINI_STORE_ID = "portal-mini-store";
export const NEON_TEMPLATE_IDS = new Set<string>([PORTAL_MINI_STORE_ID]);
export const SUBSTRAT_TEMPLATE_ID = "substrat";

export const localTemplatesData: Template[] = [
  DEFAULT_TEMPLATE,
  {
    id: "next",
    title: "Next.js Template",
    description: "Uses Next.js, React.js, Shadcn, Tailwind and TypeScript.",
    imageUrl:
      "https://github.com/user-attachments/assets/96258e4f-abce-4910-a62a-a9dff77965f2",
    githubUrl: "https://github.com/dyad-sh/nextjs-template",
    isOfficial: true,
  },
  {
    id: "react-vite-nitro",
    title: "Fullstack Vite+Nitro Template",
    description:
      "Full-stack React + Vite + Nitro backend with Shadcn, Tailwind, TypeScript.",
    imageUrl:
      "https://github.com/user-attachments/assets/5b700eab-b28c-498e-96de-8649b14c16d9",
    githubUrl: "https://github.com/dyad-sh/react-vite-nitro",
    isOfficial: true,
    isExperimental: true,
  },
  {
    id: PORTAL_MINI_STORE_ID,
    title: "Portal: Mini Store Template",
    description: "Uses Neon DB, Payload CMS, Next.js",
    imageUrl:
      "https://github.com/user-attachments/assets/ed86f322-40bf-4fd5-81dc-3b1d8a16e12b",
    githubUrl: "https://github.com/dyad-sh/portal-mini-store-template",
    isOfficial: true,
    isExperimental: true,
    requiresNeon: true,
  },
  {
    id: SUBSTRAT_TEMPLATE_ID,
    title: "Substrat App",
    description:
      "Multi-tenant business app on Substrat: tenancy, permissions and audit built in. Runs locally, no database account needed.",
    // Placeholder until Substrat publishes a card image.
    imageUrl:
      "https://github.com/user-attachments/assets/5b700eab-b28c-498e-96de-8649b14c16d9",
    isOfficial: true,
    isExperimental: true,
    appType: "substrat",
  },
];

/** Templates whose files may be swapped into an existing app in place. */
export const swappableTemplatesData: Template[] = localTemplatesData.filter(
  (template) => !template.appType,
);

/** The app type a new app created from `templateId` gets; null for ordinary apps. */
export function getAppTypeForTemplate(templateId: string): AppType | null {
  return (
    localTemplatesData.find((template) => template.id === templateId)
      ?.appType ?? null
  );
}

/**
 * Whether new apps may be created from `templateId`. Substrat apps sit behind
 * the experimental `enableSubstratApps` setting; every other template is open.
 */
export function canCreateFromTemplate(
  templateId: string,
  settings: { enableSubstratApps?: boolean | null } | null | undefined,
): boolean {
  return (
    getAppTypeForTemplate(templateId) !== "substrat" ||
    !!settings?.enableSubstratApps
  );
}
