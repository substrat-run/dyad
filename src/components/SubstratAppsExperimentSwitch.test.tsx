import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SubstratAppsExperimentSwitch } from "./SubstratAppsExperimentSwitch";

const mocks = vi.hoisted(() => ({
  settings: null as {
    enableSubstratApps?: boolean;
    selectedTemplateId: string;
  } | null,
  updateSettings: vi.fn(),
}));

vi.mock("@/hooks/useSettings", () => ({
  useSettings: () => ({
    settings: mocks.settings,
    updateSettings: mocks.updateSettings,
  }),
}));

const toggle = () =>
  screen.getByRole("switch", { name: "Allow Substrat apps" });

describe("SubstratAppsExperimentSwitch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.updateSettings.mockResolvedValue(undefined);
    // What useSettings returns before settings load.
    mocks.settings = null;
  });
  afterEach(cleanup);

  it("can't be changed until settings have loaded", () => {
    render(<SubstratAppsExperimentSwitch />);

    fireEvent.click(toggle());

    expect(mocks.updateSettings).not.toHaveBeenCalled();
  });

  it("turns Substrat apps on without touching the chosen template", () => {
    mocks.settings = { enableSubstratApps: false, selectedTemplateId: "react" };
    render(<SubstratAppsExperimentSwitch />);

    fireEvent.click(toggle());

    expect(mocks.updateSettings).toHaveBeenCalledWith({
      enableSubstratApps: true,
    });
  });

  it("moves new apps back to the default template when Substrat was chosen", () => {
    mocks.settings = {
      enableSubstratApps: true,
      selectedTemplateId: "substrat",
    };
    render(<SubstratAppsExperimentSwitch />);

    fireEvent.click(toggle());

    expect(mocks.updateSettings).toHaveBeenCalledWith({
      enableSubstratApps: false,
      selectedTemplateId: "react",
    });
  });
});
