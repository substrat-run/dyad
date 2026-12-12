import { describe, expect, it } from "vitest";

import {
  DEFAULT_TEMPLATE_ID,
  SUBSTRAT_TEMPLATE_ID,
  canCreateFromTemplate,
} from "./templates";

describe("canCreateFromTemplate", () => {
  it("keeps the Substrat template behind its setting", () => {
    expect(canCreateFromTemplate(SUBSTRAT_TEMPLATE_ID, {})).toBe(false);
    expect(
      canCreateFromTemplate(SUBSTRAT_TEMPLATE_ID, { enableSubstratApps: null }),
    ).toBe(false);
    expect(canCreateFromTemplate(SUBSTRAT_TEMPLATE_ID, null)).toBe(false);
    expect(
      canCreateFromTemplate(SUBSTRAT_TEMPLATE_ID, { enableSubstratApps: true }),
    ).toBe(true);
  });

  it("leaves every other template open", () => {
    expect(canCreateFromTemplate(DEFAULT_TEMPLATE_ID, {})).toBe(true);
    expect(canCreateFromTemplate("some-community-template", null)).toBe(true);
  });
});
