import { describe, expect, it } from "vitest";
import {
  generatedRegionViolation,
  isSubstratDesignFile,
  isSubstratDesignPhase,
  readGeneratedRegions,
} from "./design";

const CONCEPT = `# Loan desk

## Roles
<!-- substrat:roles -->
| Role | May |
<!-- /substrat:roles -->

Prose the agent writes.

<!-- substrat:entities -->
erDiagram
<!-- /substrat:entities -->
`;

describe("isSubstratDesignFile", () => {
  it("allows the design document and the model's declaration", () => {
    for (const file of [
      "spec/concept.md",
      "./src/entities.ts",
      "src\\operations.ts",
      "src/model.ts",
      "src/manifest.ts",
      "src/provision.ts",
    ]) {
      expect(isSubstratDesignFile(file), file).toBe(true);
    }
  });

  it("refuses code, generated artifacts and anything outside the app", () => {
    for (const file of [
      "src/routes.ts",
      "src/seed.ts",
      "model.json",
      "PERMISSIONS.md",
      "../spec/concept.md",
      "spec/concept.md.bak",
    ]) {
      expect(isSubstratDesignFile(file), file).toBe(false);
    }
  });
});

describe("isSubstratDesignPhase", () => {
  it("is only a Substrat app whose phase is design", () => {
    expect(
      isSubstratDesignPhase({ appType: "substrat", substratPhase: "design" }),
    ).toBe(true);
    expect(
      isSubstratDesignPhase({ appType: "substrat", substratPhase: "build" }),
    ).toBe(false);
    expect(
      isSubstratDesignPhase({ appType: "substrat", substratPhase: null }),
    ).toBe(false);
    expect(isSubstratDesignPhase({ substratPhase: "design" })).toBe(false);
  });
});

describe("generated regions of spec/concept.md", () => {
  it("reads each region by name", () => {
    const regions = readGeneratedRegions(CONCEPT);
    expect([...regions.keys()]).toEqual(["roles", "entities"]);
    expect(regions.get("entities")).toBe("erDiagram");
  });

  it("lets the prose around the regions change", () => {
    expect(
      generatedRegionViolation(
        CONCEPT,
        CONCEPT.replace("Prose the agent writes.", "New prose."),
      ),
    ).toBeNull();
  });

  it("tolerates CRLF line endings inside an unchanged region", () => {
    expect(
      generatedRegionViolation(CONCEPT, CONCEPT.replaceAll("\n", "\r\n")),
    ).toBeNull();
  });

  it("refuses an edit inside a region", () => {
    expect(
      generatedRegionViolation(
        CONCEPT,
        CONCEPT.replace("erDiagram", "erDiagram\n  loaner"),
      ),
    ).toMatch(/substrat:entities.*substrat_plan/s);
  });

  it("refuses a region that was removed", () => {
    const withoutRoles = CONCEPT.replace(
      /<!-- substrat:roles -->[\s\S]*<!-- \/substrat:roles -->\n/,
      "",
    );
    expect(generatedRegionViolation(CONCEPT, withoutRoles)).toMatch(
      /substrat:roles.*must stay/s,
    );
  });

  it("has nothing to protect in a document without regions", () => {
    expect(generatedRegionViolation("# Draft", "# Anything")).toBeNull();
  });
});
