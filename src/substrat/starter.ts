import fs from "node:fs/promises";
import path from "node:path";
import log from "electron-log";
import { substratSlugFrom } from "@/ipc/types/substrat";

import entitiesTs from "./starter/src/entities.ts.txt?raw";
import entryRoutesTs from "./starter/src/entry-routes.ts.txt?raw";
import manifestTs from "./starter/src/manifest.ts.txt?raw";
import migrationsTs from "./starter/src/migrations.ts.txt?raw";
import modelTs from "./starter/src/model.ts.txt?raw";
import moduleTs from "./starter/src/module.ts.txt?raw";
import operationsTs from "./starter/src/operations.ts.txt?raw";
import personasTs from "./starter/src/personas.ts.txt?raw";
import provisionTs from "./starter/src/provision.ts.txt?raw";
import routesTs from "./starter/src/routes.ts.txt?raw";
import worldTs from "./starter/src/world.ts.txt?raw";
import appBuildMjs from "./starter/app/build.mjs.txt?raw";
import appIndexHtml from "./starter/app/index.html.txt?raw";
import appTsconfigJson from "./starter/app/tsconfig.json.txt?raw";
import appViteConfigTs from "./starter/app/vite.config.ts.txt?raw";
import appAppTsx from "./starter/app/src/App.tsx.txt?raw";
import appMainTsx from "./starter/app/src/main.tsx.txt?raw";
import appScreensTsx from "./starter/app/src/screens.tsx.txt?raw";
import appScreensGeneratedTsx from "./starter/app/src/screens.generated.tsx.txt?raw";
import appCrudTsx from "./starter/app/src/crud.tsx.txt?raw";
import appStylesCss from "./starter/app/src/styles.css.txt?raw";
import modelJson from "./starter/model.json.txt?raw";
import permissionsMd from "./starter/PERMISSIONS.md.txt?raw";
import conceptMd from "./starter/concept.md.txt?raw";

const logger = log.scope("substrat_starter");

/**
 * The project Dyad starts a Substrat app from, written over what
 * `npm create substrat` scaffolds. The scaffold ships a bike-repair shop as
 * a reference vertical, which every app then has to take apart before it can
 * be anything else. The starter is empty instead: one module (`app`), one
 * permission, an owner role, the dev personas, and a page (`app/`) that
 * `substrat serve` serves beside the API from the first start.
 */
export const SUBSTRAT_STARTER_FILES: Readonly<Record<string, string>> = {
  "src/entities.ts": entitiesTs,
  "src/entry-routes.ts": entryRoutesTs,
  "src/manifest.ts": manifestTs,
  "src/migrations.ts": migrationsTs,
  "src/model.ts": modelTs,
  "src/module.ts": moduleTs,
  "src/operations.ts": operationsTs,
  "src/personas.ts": personasTs,
  "src/provision.ts": provisionTs,
  "src/routes.ts": routesTs,
  "src/world.ts": worldTs,
  "app/build.mjs": appBuildMjs,
  "app/index.html": appIndexHtml,
  "app/tsconfig.json": appTsconfigJson,
  "app/vite.config.ts": appViteConfigTs,
  "app/src/App.tsx": appAppTsx,
  "app/src/main.tsx": appMainTsx,
  "app/src/screens.tsx": appScreensTsx,
  "app/src/screens.generated.tsx": appScreensGeneratedTsx,
  "app/src/crud.tsx": appCrudTsx,
  "app/src/styles.css": appStylesCss,
  "model.json": modelJson,
  "PERMISSIONS.md": permissionsMd,
  "spec/concept.md": conceptMd,
};

/** What the screens need to build; `substrat serve` runs the build. */
export const SUBSTRAT_STARTER_DEV_DEPENDENCIES: Readonly<
  Record<string, string>
> = {
  vite: "^8.4.2",
  "@vitejs/plugin-react": "^6.3.1",
  react: "^19.3.1",
  "react-dom": "^19.3.1",
  "@types/react": "^19.3.3",
  "@types/react-dom": "^19.3.0",
};

const STARTER_NOTE = `> **This project was started by Dyad from an empty starter.** There is no reference
> vertical in \`src/\`: the bike-repair shop the text below mentions is not in this project,
> and where it says to reshape the reference, declare the model from scratch in
> \`src/entities.ts\` and \`src/operations.ts\` instead (Dyad writes each entity's list, read,
> add, change and delete operations when the design is checked). Names like \`bikeShopOperations\` below
> are illustrations; this app's are \`appEntities\` and \`appOperations\`, and its screens are
> in \`app/src/\`. The user has chosen Substrat for this app: skip "The honest no" below and
> design what they ask for, even when it has one user and no sharing.
`;

const README_REFERENCE_PARAGRAPH =
  /`src\/` ships with a small \*\*working reference app\*\*[\s\S]*?\n\n/;

const README_STARTER_PARAGRAPH = `\`src/\` holds the app's model (\`entities.ts\`, \`operations.ts\`) and the module, roles and
personas built from it; \`app/\` holds its screens, which \`substrat serve\` serves beside the API.

`;

/**
 * Where `substrat client` writes the screens' typed API client from. Not in
 * the starter's `package.json`: `substrat surface` emits the client too, and
 * refuses a model with no HTTP operation, which every design starts as. Dyad
 * adds it once a design is approved (see `generate.ts`).
 */
export const SUBSTRAT_STARTER_CLIENT_CONFIG = {
  model: ["src/entities.ts", "src/operations.ts"],
  entities: "appEntities",
  operations: ["appOperations"],
  out: "app/src/api.generated.ts",
  name: "App",
} as const;

type Json = Record<string, unknown>;

function asObject(value: unknown): Json {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Json)
    : {};
}

/**
 * The scaffold's `package.json`, pointed at the starter: the entry names the
 * starter's exports, `substrat serve` builds and serves `app/`, and
 * `pnpm dev` re-emits the worker entry before it starts, so an entry left
 * stale by a model change can't stop the app from starting.
 */
export function withSubstratStarterPackageJson(
  pkg: Json,
  appName?: string,
): Json {
  const substrat = asObject(pkg.substrat);
  // `npm create substrat` names no slug, and Substrat's fallback (the
  // package name) can't be relied on to be one: name it now, so the app is
  // published under the name it was created with.
  const slug =
    typeof substrat.slug === "string"
      ? substrat.slug
      : substratSlugFrom(
          typeof pkg.name === "string" && pkg.name ? pkg.name : (appName ?? ""),
        );
  const runtimeNeeds = asObject(substrat.runtimeNeeds);
  const scripts = asObject(pkg.scripts);
  const typecheck =
    typeof scripts.typecheck === "string" ? scripts.typecheck : "tsc --noEmit";
  return {
    ...pkg,
    substrat: {
      ...substrat,
      ...(slug ? { slug } : {}),
      ...(typeof substrat.name !== "string" && appName
        ? { name: appName }
        : {}),
      permissions: "src/provision.ts",
      entry: {
        ...asObject(substrat.entry),
        out: "src/worker.generated.ts",
        model: "src/operations.ts",
        operations: ["appOperations"],
        ownerRole: "owner",
        world: "src/world.ts",
        routes: "src/entry-routes.ts",
      },
      runtimeNeeds: {
        ...runtimeNeeds,
        build: "node app/build.mjs",
        assets: {
          directory: "app/dist",
          notFoundHandling: "single-page-application",
          runWorkerFirst: ["/api/*", "/internal/*"],
        },
      },
    },
    scripts: {
      ...scripts,
      dev: 'substrat entry && pnpm run web:dev && concurrently -n issuer,api,web -c magenta,blue,green "pnpm run issuer" "pnpm run server" "pnpm run web:watch"',
      "build:web": "vite build app",
      "web:dev": "vite build app --mode development",
      "web:watch": "vite build app --mode development --watch",
      typecheck: typecheck.includes("tsc -p app")
        ? typecheck
        : `${typecheck} && tsc -p app --noEmit`,
    },
    devDependencies: {
      ...asObject(pkg.devDependencies),
      ...SUBSTRAT_STARTER_DEV_DEPENDENCIES,
    },
  };
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * A starter file's text, with the app's name filled in, and its slug as the
 * entitlement key the platform grants on install.
 */
export function renderSubstratStarterFile(
  contents: string,
  appName: string,
  slug: string = substratSlugFrom(appName) ?? "app",
): string {
  return contents
    .replaceAll("__ENTITLEMENT_KEY__", slug)
    .replaceAll("__APP_TITLE_HTML__", escapeHtml(appName))
    .replaceAll("__APP_TITLE__", JSON.stringify(appName))
    .replaceAll("__PACKAGE_NAME__", appName);
}

async function readOptional(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

async function prependStarterNote(filePath: string): Promise<void> {
  const text = await readOptional(filePath);
  if (text === null || text.includes(STARTER_NOTE)) return;
  await fs.writeFile(filePath, `${STARTER_NOTE}\n${text}`);
}

/**
 * Replace the scaffold's reference vertical with Dyad's empty starter. Runs
 * once, right after `npm create substrat`, before the first commit: the
 * reference's source and tests go, the starter's are written, and the docs
 * that describe the reference say it isn't there.
 */
export async function applySubstratStarter(appPath: string): Promise<void> {
  const pkgPath = path.join(appPath, "package.json");
  const pkg = JSON.parse(await fs.readFile(pkgPath, "utf8")) as Json;
  const appName =
    typeof pkg.name === "string" && pkg.name.trim()
      ? pkg.name.trim()
      : path.basename(appPath);

  // Everything in src/ is the reference vertical's, the emitted worker entry
  // too (`pnpm dev` re-emits it from the starter).
  await fs.rm(path.join(appPath, "src"), { recursive: true, force: true });
  const testDir = path.join(appPath, "test");
  for (const name of (await fs.readdir(testDir).catch(() => [])) as string[]) {
    if (name.endsWith(".test.ts")) {
      await fs.rm(path.join(testDir, name), { force: true });
    }
  }

  const starterPkg = withSubstratStarterPackageJson(pkg, appName);
  const slug = asObject(starterPkg.substrat).slug;
  for (const [relative, contents] of Object.entries(SUBSTRAT_STARTER_FILES)) {
    const target = path.join(appPath, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(
      target,
      renderSubstratStarterFile(
        contents,
        appName,
        typeof slug === "string" ? slug : undefined,
      ),
    );
  }

  await fs.writeFile(pkgPath, `${JSON.stringify(starterPkg, null, 2)}\n`);

  const readmePath = path.join(appPath, "README.md");
  const readme = await readOptional(readmePath);
  if (readme !== null && README_REFERENCE_PARAGRAPH.test(readme)) {
    await fs.writeFile(
      readmePath,
      readme.replace(
        README_REFERENCE_PARAGRAPH,
        () => README_STARTER_PARAGRAPH,
      ),
    );
  }
  await prependStarterNote(path.join(appPath, ".substrat", "playbook.md"));
  await prependStarterNote(path.join(appPath, "AGENTS.md"));
  logger.info(`Applied Dyad's Substrat starter to ${appPath}`);
}

/**
 * Whether the app was started from Dyad's starter (its screens are in
 * `app/`), rather than from the scaffold's reference vertical: the two are
 * built differently, and the prompts say how.
 */
export async function isSubstratStarterProject(
  appPath: string,
): Promise<boolean> {
  try {
    await fs.access(path.join(appPath, "app", "src", "screens.tsx"));
    return true;
  } catch {
    return false;
  }
}
