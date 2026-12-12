import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SubstratSpec } from "@/ipc/types";

const mocks = vi.hoisted(() => ({
  spec: null as unknown as SubstratSpec,
  mutate: vi.fn(),
  refetch: vi.fn(),
  streamMessage: vi.fn(),
  restartApp: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, string>) =>
      options ? `${key} ${JSON.stringify(options)}` : key,
  }),
}));
vi.mock("@/atoms/appAtoms", () => ({ selectedAppIdAtom: Symbol("app-id") }));
vi.mock("@/atoms/chatAtoms", () => ({ selectedChatIdAtom: Symbol("chat-id") }));
vi.mock("jotai", () => ({ useAtomValue: () => 3 }));
vi.mock("@/hooks/useRunApp", () => ({
  useRunApp: () => ({ restartApp: mocks.restartApp }),
}));
vi.mock("@/hooks/useStreamChat", () => ({
  useStreamChat: () => ({ streamMessage: mocks.streamMessage }),
}));
vi.mock("@/hooks/useLoadApp", () => ({
  useLoadApp: () => ({
    app: { id: 3, appType: "substrat", substratPhase: "design" },
  }),
}));
vi.mock("@/hooks/useSubstratSpec", () => ({
  useSubstratSpec: () => ({
    data: mocks.spec,
    isPending: false,
    isError: false,
    isFetching: false,
    refetch: mocks.refetch,
  }),
  useApproveSubstratDesign: () => ({ mutate: mocks.mutate, isPending: false }),
}));
vi.mock("@/components/chat/DyadMarkdownParser", () => ({
  VanillaMarkdownParser: ({ content }: { content: string }) => (
    <div data-testid="markdown">{content}</div>
  ),
}));
vi.mock("@/lib/toast", () => ({ showError: vi.fn(), showSuccess: vi.fn() }));

import {
  SubstratSpecPanel,
  substratApprovedPrompt,
  withoutHtmlComments,
} from "./SubstratSpecPanel";

const baseSpec = (): SubstratSpec => ({
  phase: "design",
  concept:
    "# Loan desk\n<!-- substrat:entities -->\nerDiagram\n<!-- /substrat:entities -->",
  permissions: "# Permissions",
  modelHtml: "<html><body>model</body></html>",
  api: null,
  plan: {
    ok: true,
    markdown: "# Concept delta",
    digest: "e3ed",
    bump: "minor",
    approvable: true,
  },
  defaultApprover: "Greta",
});

beforeEach(() => {
  mocks.spec = baseSpec();
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function openDelta() {
  const user = userEvent.setup();
  render(<SubstratSpecPanel />);
  await user.click(screen.getByTestId("substrat-spec-delta-tab"));
  return user;
}

describe("withoutHtmlComments", () => {
  it("drops the markers the renderer would print", () => {
    expect(withoutHtmlComments("a\n<!-- x -->\nb")).toBe("a\n\nb");
  });
});

describe("SubstratSpecPanel", () => {
  it("shows the concept without the generated-region markers", () => {
    render(<SubstratSpecPanel />);
    const concept = screen.getByTestId("markdown");
    expect(concept.textContent).toContain("erDiagram");
    expect(concept.textContent).not.toContain("<!--");
    expect(screen.getByText("substratSpec.phaseDesign")).toBeTruthy();
  });

  it("renders the model page with nothing allowed to run", async () => {
    const user = userEvent.setup();
    render(<SubstratSpecPanel />);
    await user.click(screen.getByText("substratSpec.tabs.model"));
    const frame = document.querySelector("iframe");
    expect(frame?.getAttribute("sandbox")).toBe("");
    expect(frame?.getAttribute("srcdoc")).toContain("model");
  });

  it("only offers the API tab when the project has one", () => {
    render(<SubstratSpecPanel />);
    expect(screen.queryByText("substratSpec.tabs.api")).toBeNull();
    cleanup();
    mocks.spec = {
      ...baseSpec(),
      api: [{ method: "GET", path: "/loans", summary: null }],
    };
    render(<SubstratSpecPanel />);
    expect(screen.getByText("substratSpec.tabs.api")).toBeTruthy();
  });

  it("approves the delta shown, once the user says why", async () => {
    const user = await openDelta();
    const button = screen.getByTestId(
      "substrat-approve-button",
    ) as HTMLButtonElement;
    expect(
      (screen.getByLabelText("substratSpec.approverLabel") as HTMLInputElement)
        .value,
    ).toBe("Greta");
    expect(button.disabled).toBe(true);

    await user.type(
      screen.getByLabelText("substratSpec.reasonLabel"),
      "  It fits the loan desk  ",
    );
    expect(button.disabled).toBe(false);
    fireEvent.submit(screen.getByTestId("substrat-approve-form"));

    expect(mocks.mutate).toHaveBeenCalledWith(
      { appId: 3, digest: "e3ed", by: "Greta", why: "It fits the loan desk" },
      expect.any(Object),
    );
  });

  it("tells the chat to keep building once the design is approved", async () => {
    const user = await openDelta();
    await user.type(screen.getByLabelText("substratSpec.reasonLabel"), "Yes");
    fireEvent.submit(screen.getByTestId("substrat-approve-form"));
    expect(mocks.streamMessage).not.toHaveBeenCalled();

    const [, { onSuccess }] = mocks.mutate.mock.calls.at(-1)!;
    const result = {
      digest: "e3ed",
      commitHash: "abc",
      phase: "build",
      generated: ["migration `0001-add-app_loans`"],
      problems: [],
    };
    onSuccess(result);
    expect(mocks.restartApp).toHaveBeenCalledWith({ appId: 3 });
    expect(mocks.streamMessage).toHaveBeenCalledWith({
      prompt: substratApprovedPrompt(result),
      chatId: 3,
      appId: 3,
    });
  });

  it("tells the chat what Dyad generated and what is left", () => {
    const prompt = substratApprovedPrompt({
      digest: "e3ed",
      generated: ["migration `0001-add-app_loans`"],
      problems: ["`substrat client` failed"],
    });
    expect(prompt).toContain("digest e3ed");
    expect(prompt).toContain("- migration `0001-add-app_loans`");
    expect(prompt).toMatch(
      /couldn't finish these[^]*- `substrat client` failed/,
    );
    expect(
      substratApprovedPrompt({ digest: "e3ed", generated: [], problems: [] }),
    ).toBe(
      "I approved the design in the Spec tab (digest e3ed). Continue building it.",
    );
  });

  it("needs a name to approve", async () => {
    const user = await openDelta();
    await user.clear(screen.getByLabelText("substratSpec.approverLabel"));
    await user.type(screen.getByLabelText("substratSpec.reasonLabel"), "Yes");
    expect(
      (screen.getByTestId("substrat-approve-button") as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("has nothing to approve when the model is the approved one", async () => {
    mocks.spec = {
      ...baseSpec(),
      plan: { ...(baseSpec().plan as object), approvable: false } as never,
    };
    await openDelta();
    expect(screen.getByTestId("substrat-spec-nothing-to-approve")).toBeTruthy();
    expect(screen.queryByTestId("substrat-approve-form")).toBeNull();
  });

  it("shows the failing step instead of a delta", async () => {
    mocks.spec = {
      ...baseSpec(),
      plan: { ok: false, step: "substrat surface", output: "TS1005" },
    };
    await openDelta();
    expect(
      screen.getByTestId("substrat-spec-plan-failed").textContent,
    ).toContain("TS1005");
    expect(screen.queryByTestId("substrat-approve-form")).toBeNull();
  });
});
