import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SubstratPublishChanges, SubstratPublishState } from "@/ipc/types";

const mocks = vi.hoisted(() => ({
  state: null as unknown as SubstratPublishState,
  changes: undefined as SubstratPublishChanges | undefined,
  changesFor: vi.fn(),
  signIn: vi.fn(),
  publish: vi.fn(),
  acknowledge: vi.fn(),
  domain: vi.fn(),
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
  useSubstratPublishChanges: (
    _appId: number,
    versionId: string | null,
    enabled: boolean,
  ) => {
    mocks.changesFor(versionId, enabled);
    return { data: enabled ? mocks.changes : undefined };
  },
  useSubstratSignIn: () => ({ mutate: mocks.signIn, isPending: false }),
  useSubstratPublish: () => ({ mutate: mocks.publish, isPending: false }),
  useSubstratAcknowledge: () => ({
    mutate: mocks.acknowledge,
    isPending: false,
  }),
  useSubstratDomain: () => ({
    mutate: mocks.domain,
    isPending: false,
    error: null,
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
  installUrl: null,
  install: null,
  catalogName: null,
  settings: [],
  hostnames: [],
});

const installed = (): SubstratPublishState => ({
  ...signedIn(),
  workspace: "t-5ra4yxscep",
  live: { versionId: "01OLD", version: "0.0.0" },
  url: "https://dyad-publish-test-markus.global.substrat.run",
  installUrl: "https://app.substrat.net/t-5ra4yxscep/apps/new",
  install: {
    scopeId: "01SCOPE",
    name: "Dyad publish test",
    dashboardUrl: "https://app.substrat.net/t-5ra4yxscep/apps/01SCOPE/overview",
    settingsUrl: "https://app.substrat.net/t-5ra4yxscep/apps/01SCOPE/settings",
  },
  settings: [
    {
      key: "CLIENT_ID",
      label: "Client ID",
      description: null,
      group: null,
      required: true,
      secret: false,
      set: true,
      value: "abc123",
    },
    {
      key: "CLIENT_SECRET",
      label: null,
      description: null,
      group: null,
      required: true,
      secret: true,
      set: true,
      value: null,
    },
    {
      key: "GREETING",
      label: null,
      description: null,
      group: null,
      required: false,
      secret: false,
      set: false,
      value: null,
    },
  ],
  hostnames: [
    {
      hostname: "dyad-publish-test-markus.global.substrat.run",
      surface: "app",
      status: "active",
      canonical: true,
      custom: false,
    },
    {
      hostname: "todo.example.com",
      surface: "app",
      status: "verifying",
      canonical: false,
      custom: true,
    },
  ],
});

beforeEach(() => {
  mocks.state = signedIn();
  mocks.changes = undefined;
  mocks.changesFor.mockReset();
  for (const fn of [
    mocks.signIn,
    mocks.publish,
    mocks.acknowledge,
    mocks.domain,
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
    expect(
      screen.getByText(/^substratPublish\.notInstalled .*dyad-publish-test/),
    ).toBeTruthy();
    fireEvent.click(screen.getByText("substratPublish.openDashboard"));
    expect(mocks.openExternalUrl).toHaveBeenCalledWith(
      "https://app.substrat.net",
    );
  });

  it("links straight to the workspace's install page", () => {
    mocks.state = {
      ...signedIn(),
      workspace: "t-5ra4yxscep",
      live: { versionId: "01OLD", version: "0.0.0" },
      installUrl: "https://app.substrat.net/t-5ra4yxscep/apps/new",
    };
    render(<SubstratPublishCard appId={3} />);
    fireEvent.click(screen.getByTestId("substrat-install"));
    expect(mocks.openExternalUrl).toHaveBeenCalledWith(
      "https://app.substrat.net/t-5ra4yxscep/apps/new",
    );
    expect(screen.queryByTestId("substrat-settings")).toBeNull();
  });

  it("opens the installed app and its dashboard page", () => {
    mocks.state = installed();
    render(<SubstratPublishCard appId={3} />);
    fireEvent.click(screen.getByText("substratPublish.openApp"));
    fireEvent.click(screen.getByTestId("substrat-open-install"));
    expect(mocks.openExternalUrl.mock.calls.map(([url]) => url)).toEqual([
      "https://dyad-publish-test-markus.global.substrat.run",
      "https://app.substrat.net/t-5ra4yxscep/apps/01SCOPE/overview",
    ]);
    expect(screen.queryByTestId("substrat-install")).toBeNull();
  });

  it("shows the settings without secret values, edited in the dashboard", () => {
    mocks.state = installed();
    render(<SubstratPublishCard appId={3} />);
    const settings = screen.getByTestId("substrat-settings");
    expect(settings.textContent).toContain("Client ID");
    expect(settings.textContent).toContain("abc123");
    expect(settings.textContent).toContain("substratPublish.settingSecretSet");
    expect(settings.textContent).toContain("substratPublish.settingNotSet");
    fireEvent.click(screen.getByTestId("substrat-edit-settings"));
    expect(mocks.openExternalUrl).toHaveBeenCalledWith(
      "https://app.substrat.net/t-5ra4yxscep/apps/01SCOPE/settings",
    );
  });

  it("adds a domain only once it is one", () => {
    mocks.state = installed();
    render(<SubstratPublishCard appId={3} />);
    const input = screen.getByTestId("substrat-domain-input");
    const add = screen.getByTestId("substrat-domain-add") as HTMLButtonElement;
    fireEvent.change(input, { target: { value: "not a domain" } });
    expect(add.disabled).toBe(true);
    fireEvent.change(input, { target: { value: "Shop.Example.com" } });
    fireEvent.click(add);
    expect(mocks.domain).toHaveBeenCalledWith(
      { kind: "add", domain: "shop.example.com" },
      expect.anything(),
    );
  });

  it("checks and removes only the user's own domains, removal confirmed", () => {
    mocks.state = installed();
    render(<SubstratPublishCard appId={3} />);
    // One own domain: Substrat's own address has no buttons.
    expect(screen.getAllByTestId("substrat-domain-remove")).toHaveLength(1);
    fireEvent.click(screen.getByTestId("substrat-domain-check"));
    expect(mocks.domain).toHaveBeenLastCalledWith(
      { kind: "check", hostname: "todo.example.com" },
      expect.anything(),
    );
    fireEvent.click(screen.getByTestId("substrat-domain-remove"));
    expect(mocks.domain).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("substrat-domain-confirm-remove"));
    expect(mocks.domain).toHaveBeenLastCalledWith(
      { kind: "remove", hostname: "todo.example.com" },
      expect.anything(),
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

describe("SubstratPublishCard and what isn't published", () => {
  const live = (): SubstratPublishState => ({
    ...signedIn(),
    workspace: "t-5ra4yxscep",
    live: { versionId: "01LIVE", version: "0.0.3" },
  });

  it("lists what the live version doesn't have, and offers to publish it", () => {
    mocks.state = live();
    mocks.changes = {
      versionId: "01LIVE",
      known: true,
      commits: [
        { hash: "b2", subject: "Show overdue tasks in red" },
        { hash: "a1", subject: "Add due dates" },
      ],
      moreCommits: 3,
      uncommitted: true,
    };
    render(<SubstratPublishCard appId={3} />);
    expect(mocks.changesFor).toHaveBeenCalledWith("01LIVE", true);
    const box = screen.getByTestId("substrat-unpublished");
    expect(box.textContent).toContain(
      'substratPublish.changesSince {"version":"0.0.3"}',
    );
    expect(box.textContent).toContain("Show overdue tasks in red");
    expect(box.textContent).toContain(
      'substratPublish.moreChanges {"count":3}',
    );
    expect(box.textContent).toContain("substratPublish.uncommittedChanges");
    expect(screen.getByTestId("substrat-publish").textContent).toBe(
      "substratPublish.publishChanges",
    );
  });

  it("says when the live version has everything", () => {
    mocks.state = live();
    mocks.changes = {
      versionId: "01LIVE",
      known: true,
      commits: [],
      moreCommits: 0,
      uncommitted: false,
    };
    render(<SubstratPublishCard appId={3} />);
    expect(screen.getByTestId("substrat-up-to-date")).toBeTruthy();
    expect(screen.getByTestId("substrat-publish").textContent).toBe(
      "substratPublish.publish",
    );
  });

  it("compares with the version waiting for the user", () => {
    mocks.state = {
      ...live(),
      review: {
        versionId: "01NEW",
        version: "0.0.4",
        text: "diff",
        needs: ["--ack-permissions"],
        review: "tok",
      },
    };
    mocks.changes = {
      versionId: "01NEW",
      known: true,
      commits: [{ hash: "c3", subject: "Rename lists" }],
      moreCommits: 0,
      uncommitted: false,
    };
    render(<SubstratPublishCard appId={3} />);
    expect(mocks.changesFor).toHaveBeenCalledWith("01NEW", true);
    expect(screen.getByTestId("substrat-unpublished").textContent).toContain(
      'substratPublish.changesAfterWaiting {"version":"0.0.4"}',
    );
  });

  it("says it can't tell for a version Dyad didn't publish", () => {
    mocks.state = live();
    mocks.changes = {
      versionId: "01LIVE",
      known: false,
      commits: [],
      moreCommits: 0,
      uncommitted: false,
    };
    render(<SubstratPublishCard appId={3} />);
    expect(screen.getByTestId("substrat-changes-unknown")).toBeTruthy();
  });

  it("asks nothing before the first publish", () => {
    render(<SubstratPublishCard appId={3} />);
    expect(mocks.changesFor).toHaveBeenCalledWith(null, false);
    expect(screen.queryByTestId("substrat-unpublished")).toBeNull();
  });
});
