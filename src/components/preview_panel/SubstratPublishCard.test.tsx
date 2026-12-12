import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SubstratPublishState } from "@/ipc/types";

const mocks = vi.hoisted(() => ({
  state: null as unknown as SubstratPublishState,
  signIn: vi.fn(),
  publish: vi.fn(),
  acknowledge: vi.fn(),
  openExternalUrl: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, string>) =>
      options ? `${key} ${JSON.stringify(options)}` : key,
  }),
}));
vi.mock("@/ipc/types", () => ({
  ipc: { system: { openExternalUrl: mocks.openExternalUrl } },
}));
vi.mock("@/hooks/useSubstratPublish", () => ({
  useSubstratPublishState: () => ({
    data: mocks.state,
    isLoading: false,
    error: null,
    isFetching: false,
    refetch: vi.fn(),
  }),
  useSubstratSignIn: () => ({ mutate: mocks.signIn, isPending: false }),
  useSubstratPublish: () => ({ mutate: mocks.publish, isPending: false }),
  useSubstratAcknowledge: () => ({
    mutate: mocks.acknowledge,
    isPending: false,
  }),
}));

import { SubstratPublishCard } from "./SubstratPublishCard";

const signedIn = (): SubstratPublishState => ({
  signedIn: true,
  account: "someone",
  error: null,
  workspaces: [
    { id: "t-0wv2mwk4j5", name: "Egeryd" },
    { id: "t-5ra4yxscep", name: "Markus" },
  ],
  workspace: null,
  slug: "dyad-publish-test",
  live: null,
  review: null,
  url: null,
  dashboardUrl: "https://app.substrat.net",
});

beforeEach(() => {
  mocks.state = signedIn();
  for (const fn of [
    mocks.signIn,
    mocks.publish,
    mocks.acknowledge,
    mocks.openExternalUrl,
  ]) {
    fn.mockReset();
  }
});

afterEach(cleanup);

describe("SubstratPublishCard", () => {
  it("offers to sign in when signed out", () => {
    mocks.state = { ...signedIn(), signedIn: false, account: null };
    render(<SubstratPublishCard appId={3} />);
    expect(screen.getByText("substratPublish.signedOut")).toBeTruthy();
    fireEvent.click(screen.getByTestId("substrat-sign-in"));
    expect(mocks.signIn).toHaveBeenCalled();
  });

  it("publishes only once a workspace is chosen, naming it", () => {
    render(<SubstratPublishCard appId={3} />);
    const button = screen.getByTestId("substrat-publish") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.change(screen.getByTestId("substrat-workspace"), {
      target: { value: "t-5ra4yxscep" },
    });
    expect(button.disabled).toBe(false);
    expect(button.textContent).toContain('"workspace":"Markus"');
    fireEvent.click(button);
    expect(mocks.publish).toHaveBeenCalledWith(
      { workspace: "t-5ra4yxscep", slug: "dyad-publish-test" },
      expect.anything(),
    );
  });

  it("lets the user rename the app before its first publish, but not to anything", () => {
    render(<SubstratPublishCard appId={3} />);
    fireEvent.change(screen.getByTestId("substrat-workspace"), {
      target: { value: "t-5ra4yxscep" },
    });
    const slug = screen.getByTestId("substrat-slug");
    const button = screen.getByTestId("substrat-publish") as HTMLButtonElement;
    fireEvent.change(slug, { target: { value: "Bad name!" } });
    expect(button.disabled).toBe(true);
    fireEvent.change(slug, { target: { value: "todos" } });
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(mocks.publish).toHaveBeenCalledWith(
      { workspace: "t-5ra4yxscep", slug: "todos" },
      expect.anything(),
    );
  });

  it("keeps a pinned app in its workspace", () => {
    mocks.state = { ...signedIn(), workspace: "t-5ra4yxscep" };
    render(<SubstratPublishCard appId={3} />);
    expect(screen.queryByTestId("substrat-workspace")).toBeNull();
    expect(screen.queryByTestId("substrat-slug")).toBeNull();
    expect(
      screen.getByText(
        /substratPublish\.pinnedWorkspace .*"workspace":"Markus"/,
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByTestId("substrat-publish"));
    expect(mocks.publish).toHaveBeenCalledWith(
      { workspace: "t-5ra4yxscep" },
      expect.anything(),
    );
  });

  it("links to the dashboard until the app is installed", () => {
    mocks.state = {
      ...signedIn(),
      workspace: "t-5ra4yxscep",
      live: { versionId: "01OLD", version: "0.0.0" },
    };
    render(<SubstratPublishCard appId={3} />);
    expect(screen.getByText("substratPublish.notInstalled")).toBeTruthy();
    fireEvent.click(screen.getByText("substratPublish.openDashboard"));
    expect(mocks.openExternalUrl).toHaveBeenCalledWith(
      "https://app.substrat.net",
    );
  });

  it("opens the installed app", () => {
    mocks.state = {
      ...signedIn(),
      workspace: "t-5ra4yxscep",
      live: { versionId: "01OLD", version: "0.0.0" },
      url: "https://dyad-publish-test-markus.global.substrat.run",
    };
    render(<SubstratPublishCard appId={3} />);
    fireEvent.click(screen.getByText("substratPublish.openApp"));
    expect(mocks.openExternalUrl).toHaveBeenCalledWith(
      "https://dyad-publish-test-markus.global.substrat.run",
    );
  });

  it("shows what is waiting and acknowledges exactly that diff", () => {
    mocks.state = {
      ...signedIn(),
      workspace: "t-5ra4yxscep",
      live: { versionId: "01OLD", version: "0.0.0" },
      review: {
        versionId: "01NEW",
        version: "0.0.1",
        text: "permission changes:\n  + app:manage  Manage the app",
        needs: ["--ack-permissions"],
        review: "01OLD:abc",
      },
    };
    render(<SubstratPublishCard appId={3} />);
    expect(screen.getByTestId("substrat-review").textContent).toContain(
      "+ app:manage  Manage the app",
    );
    fireEvent.click(screen.getByTestId("substrat-acknowledge"));
    expect(mocks.acknowledge).toHaveBeenCalledWith(
      { versionId: "01NEW", review: "01OLD:abc" },
      expect.anything(),
    );
  });
});
