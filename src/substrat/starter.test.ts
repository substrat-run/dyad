import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  SUBSTRAT_STARTER_FILES,
  applySubstratStarter,
  renderSubstratStarterFile,
  withSubstratStarterPackageJson,
} from "./starter";

const SCAFFOLD_PACKAGE = {
  name: "crm",
  substrat: {
    permissions: "src/provision.ts",
    entry: {
      out: "src/worker.generated.ts",
      model: "src/operations.ts",
      operations: ["bikeShopOperations"],
      ownerRole: "workshop-admin",
      world: "src/world.ts",
      attachments: true,
      routes: "src/entry-routes.ts",
    },
    runtimeNeeds: {
      entry: "src/worker.generated.ts",
      stores: [{ binding: "SCOPE", class: "ScopeDO" }],
    },
  },
  scripts: {
    dev: 'concurrently -n issuer,api "pnpm run issuer" "pnpm run server"',
    server: "substrat serve",
    typecheck: "tsc --noEmit && tsc -p tsconfig.worker.json --noEmit",
  },
  devDependencies: { "@substrat-run/cli": "^0.90.1" },
};

let appPath: string;
beforeEach(async () => {
  appPath = await mkdtemp(path.join(os.tmpdir(), "dyad-substrat-starter-"));
});
afterEach(async () => {
  await rm(appPath, { recursive: true, force: true });
});

async function writeScaffold() {
  await mkdir(path.join(appPath, "src"), { recursive: true });
  await mkdir(path.join(appPath, "test"), { recursive: true });
  await mkdir(path.join(appPath, ".substrat"), { recursive: true });
  await writeFile(
    path.join(appPath, "package.json"),
    JSON.stringify(SCAFFOLD_PACKAGE, null, 2),
  );
  await writeFile(path.join(appPath, "src", "seed.ts"), "// bike shop seed");
  await writeFile(path.join(appPath, "src", "worker.generated.ts"), "// old");
  await writeFile(path.join(appPath, "test", "setup.ts"), "// setup");
  await writeFile(path.join(appPath, "test", "scenario.test.ts"), "// bikes");
  await writeFile(
    path.join(appPath, "README.md"),
    "# crm\n\n`src/` ships with a small **working reference app** (a bike-repair shop, green via\n`npm test`) — your worked example.\n\n## Build it\n",
  );
  await writeFile(
    path.join(appPath, ".substrat", "playbook.md"),
    "# Playbook\n\n## Step 1 — Interview\n",
  );
  await writeFile(path.join(appPath, "AGENTS.md"), "# Rules\n");
}

describe("applySubstratStarter", () => {
  it("replaces the reference vertical with the starter", async () => {
    await writeScaffold();
    await applySubstratStarter(appPath);

    const src = (await readdir(path.join(appPath, "src"))).sort();
    expect(src).not.toContain("seed.ts");
    expect(src).not.toContain("worker.generated.ts");
    expect(src).toContain("entities.ts");
    expect(await readdir(path.join(appPath, "test"))).toEqual(["setup.ts"]);
    for (const relative of Object.keys(SUBSTRAT_STARTER_FILES)) {
      await expect(
        readFile(path.join(appPath, relative), "utf8"),
      ).resolves.toBeTypeOf("string");
    }
  });

  it("fills in the app's name", async () => {
    await writeScaffold();
    await applySubstratStarter(appPath);

    const html = await readFile(path.join(appPath, "app/index.html"), "utf8");
    expect(html).toContain("<title>crm</title>");
    const app = await readFile(path.join(appPath, "app/src/App.tsx"), "utf8");
    expect(app).toContain('<strong>{"crm"}</strong>');
    const permissions = await readFile(
      path.join(appPath, "PERMISSIONS.md"),
      "utf8",
    );
    expect(permissions).toContain("# Permission snapshot — crm");
    for (const relative of Object.keys(SUBSTRAT_STARTER_FILES)) {
      const text = await readFile(path.join(appPath, relative), "utf8");
      expect(text).not.toMatch(/__[A-Z_]+__/);
      expect(text).not.toMatch(/bike/i);
    }
  });

  it("says in the docs that the reference vertical isn't there", async () => {
    await writeScaffold();
    await applySubstratStarter(appPath);
    await applySubstratStarter(appPath);

    const readme = await readFile(path.join(appPath, "README.md"), "utf8");
    expect(readme).not.toContain("bike-repair");
    expect(readme).toContain("## Build it");
    for (const doc of [".substrat/playbook.md", "AGENTS.md"]) {
      const text = await readFile(path.join(appPath, doc), "utf8");
      expect(text.match(/started by Dyad from an empty starter/g)).toHaveLength(
        1,
      );
    }
  });
});

describe("withSubstratStarterPackageJson", () => {
  it("names the app's slug and title, which the scaffold leaves out", () => {
    const pkg = withSubstratStarterPackageJson(
      { ...SCAFFOLD_PACKAGE, name: "Substrat Todo" },
      "Substrat Todo",
    ) as any;
    expect(pkg.substrat.slug).toBe("substrat-todo");
    expect(pkg.substrat.name).toBe("Substrat Todo");
  });

  it("keeps a slug and title the package already has", () => {
    const pkg = withSubstratStarterPackageJson(
      {
        ...SCAFFOLD_PACKAGE,
        substrat: { ...SCAFFOLD_PACKAGE.substrat, slug: "crm-x", name: "X" },
      },
      "crm",
    ) as any;
    expect(pkg.substrat).toMatchObject({ slug: "crm-x", name: "X" });
  });

  it("points the entry and assets at the starter", () => {
    const pkg = withSubstratStarterPackageJson(SCAFFOLD_PACKAGE) as any;
    expect(pkg.substrat.entry).toMatchObject({
      operations: ["appOperations"],
      ownerRole: "owner",
      attachments: true,
    });
    // `substrat surface` would refuse it until an operation has an HTTP route.
    expect(pkg.substrat.client).toBeUndefined();
    expect(pkg.substrat.runtimeNeeds).toMatchObject({
      entry: "src/worker.generated.ts",
      build: "node app/build.mjs",
      assets: { directory: "app/dist" },
    });
    expect(pkg.devDependencies).toMatchObject({
      "@substrat-run/cli": "^0.90.1",
      vite: expect.any(String),
      react: expect.any(String),
    });
  });

  it("re-emits the worker entry and builds the page before the servers start", () => {
    const pkg = withSubstratStarterPackageJson(SCAFFOLD_PACKAGE) as any;
    expect(pkg.scripts.dev).toMatch(
      /^substrat entry && pnpm run web:dev && concurrently .*"pnpm run server"/,
    );
    expect(pkg.scripts.server).toBe("substrat serve");
    expect(pkg.scripts.typecheck).toBe(
      "tsc --noEmit && tsc -p tsconfig.worker.json --noEmit && tsc -p app --noEmit",
    );
    const again = withSubstratStarterPackageJson(pkg) as any;
    expect(again.scripts.typecheck).toBe(pkg.scripts.typecheck);
  });
});

describe("the starter's entitlement key", () => {
  it("is the app's slug, the key installing it grants", async () => {
    await writeScaffold();
    await applySubstratStarter(appPath);

    const pkg = JSON.parse(
      await readFile(path.join(appPath, "package.json"), "utf8"),
    );
    expect(pkg.substrat.slug).toBe("crm");
    await expect(
      readFile(path.join(appPath, "src/manifest.ts"), "utf8"),
    ).resolves.toContain("entitlementKey: 'crm',");
    await expect(
      readFile(path.join(appPath, "src/provision.ts"), "utf8"),
    ).resolves.toContain("export const ENTITLEMENT_KEYS = ['crm'];");
  });
});

describe("renderSubstratStarterFile", () => {
  it("escapes the name for HTML and JSX", () => {
    expect(
      renderSubstratStarterFile(
        "<title>__APP_TITLE_HTML__</title><b>{__APP_TITLE__}</b>",
        'A <"b"> & c',
      ),
    ).toBe(
      '<title>A &lt;&quot;b&quot;&gt; &amp; c</title><b>{"A <\\"b\\"> & c"}</b>',
    );
  });
});
