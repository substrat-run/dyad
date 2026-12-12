import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SubstratProject, SubstratProjectList } from "@/ipc/types";

const mocks = vi.hoisted(() => ({
  list: undefined as SubstratProjectList | undefined,
  signIn: vi.fn(),
  importProject: vi.fn(),
  navigate: vi.fn(),
  setSelectedAppId: vi.fn(),
  selectChat: vi.fn(),
  refreshApps: vi.fn(),
  onDone: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, string>) =>
      options ? `${key} ${JSON.stringify(options)}` : key,
  }),
}));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
}));
vi.mock("jotai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("jotai")>()),
  useSetAtom: () => mocks.setSelectedAppId,
}));
vi.mock("@/hooks/useSelectChat", () => ({
  useSelectChat: () => ({ selectChat: mocks.selectChat }),
}));
vi.mock("@/hooks/useLoadApps", () => ({
  useLoadApps: () => ({ refreshApps: mocks.refreshApps }),
}));
vi.mock("@/lib/toast", () => ({ showError: vi.fn(), showSuccess: vi.fn() }));
vi.mock("@/hooks/useSubstratProjects", () => ({
  useSubstratProjects: () => ({
    data: mocks.list,
    isLoading: false,
    isError: false,
    isFetching: false,
    error: null,
    refetch: vi.fn(),
  }),
  useSubstratProjectsSignIn: () => ({
    mutate: mocks.signIn,
    isPending: false,
  }),
  useImportSubstratProject: () => ({
    mutate: mocks.importProject,
    isPending: false,
    variables: undefined,
  }),
}));

import { SubstratProjectsTab } from "./SubstratProjectsTab";

const WS = "t-5ra4yxscep";

function project(overrides: Partial<SubstratProject>): SubstratProject {
  return {
    workspace: WS,
    slug: "app",
    name: "App",
    version: "0.0.1",
    updatedAt: "2026-12-12T13:32:06.948Z",
    liveVersion: null,
    gitRepo: null,
    dyadAppId: null,
    ...overrides,
  };
}

function signedIn(projects: SubstratProject[]): SubstratProjectList {
  return {
    signedIn: true,
    account: "someone",
    error: null,
    workspaces: [{ id: WS, name: "Markus", error: null, projects }],
  };
}

describe("SubstratProjectsTab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.list = undefined;
  });
  afterEach(cleanup);

  it("offers sign-in when signed out", () => {
    mocks.list = {
      signedIn: false,
      account: null,
      error: null,
      workspaces: [],
    };
    render(<SubstratProjectsTab onDone={mocks.onDone} />);
    fireEvent.click(screen.getByTestId("substrat-projects-sign-in"));
    expect(mocks.signIn).toHaveBeenCalled();
  });

  it("opens an app Dyad already has", () => {
    mocks.list = signedIn([
      project({ slug: "substrat-todo", name: "Substrat Todo", dyadAppId: 7 }),
    ]);
    render(<SubstratProjectsTab onDone={mocks.onDone} />);
    const row = screen.getByTestId("substrat-project-substrat-todo");
    fireEvent.click(row.querySelector("[data-testid=substrat-project-open]")!);
    expect(mocks.setSelectedAppId).toHaveBeenCalledWith(7);
    expect(mocks.onDone).toHaveBeenCalled();
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/app-details",
      search: { appId: 7 },
    });
    expect(screen.queryByTestId("substrat-projects-source-only-help")).toBe(
      null,
    );
  });

  it("imports an app pushed from GitHub, and opens its chat", async () => {
    mocks.list = signedIn([
      project({
        slug: "stride",
        name: "Stride",
        gitRepo: "markusahlstrand/stride",
        liveVersion: "0.0.34",
      }),
    ]);
    mocks.importProject.mockImplementation((_input, options) =>
      options.onSuccess({ appId: 9, chatId: 3 }),
    );
    render(<SubstratProjectsTab onDone={mocks.onDone} />);
    const row = screen.getByTestId("substrat-project-stride");
    expect(row.textContent).toContain("markusahlstrand/stride");
    expect(row.textContent).toContain("substratProjects.live");
    fireEvent.click(
      row.querySelector("[data-testid=substrat-project-import]")!,
    );
    expect(mocks.importProject).toHaveBeenCalledWith(
      {
        workspace: WS,
        slug: "stride",
        name: "Stride",
        gitRepo: "markusahlstrand/stride",
      },
      expect.anything(),
    );
    await vi.waitFor(() => expect(mocks.refreshApps).toHaveBeenCalled());
    expect(mocks.selectChat).toHaveBeenCalledWith({ chatId: 3, appId: 9 });
    expect(mocks.setSelectedAppId).toHaveBeenCalledWith(9);
  });

  it("explains an app whose source is only on Substrat", () => {
    mocks.list = signedIn([project({ slug: "pingis", name: "Pingis" })]);
    render(<SubstratProjectsTab onDone={mocks.onDone} />);
    const row = screen.getByTestId("substrat-project-pingis");
    expect(
      row.querySelector("[data-testid=substrat-project-source-only]"),
    ).not.toBeNull();
    expect(row.querySelector("button")).toBeNull();
    expect(
      screen.getByTestId("substrat-projects-source-only-help"),
    ).toBeTruthy();
  });

  it("shows why a workspace couldn't be read", () => {
    mocks.list = {
      ...signedIn([]),
      workspaces: [
        { id: "t-pool", name: "Pool", error: "forbidden", projects: [] },
      ],
    };
    render(<SubstratProjectsTab onDone={mocks.onDone} />);
    expect(screen.getByText("forbidden")).toBeTruthy();
    expect(screen.queryByText("substratProjects.empty")).toBeNull();
  });
});
