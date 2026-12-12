import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  waitForChatActorIdle: vi.fn(),
  getChatLastCompletionOutcome: vi.fn(),
  dispatchChatIntentAndWait: vi.fn(),
  findApp: vi.fn(),
}));
vi.mock("@/ipc/services/chat_actor_service", () => ({
  waitForChatActorIdle: mocks.waitForChatActorIdle,
  getChatLastCompletionOutcome: mocks.getChatLastCompletionOutcome,
  dispatchChatIntentAndWait: mocks.dispatchChatIntentAndWait,
}));
vi.mock("@/db", () => ({
  db: { query: { apps: { findFirst: mocks.findApp } } },
}));

import {
  continueBuildingAfterTurn,
  substratAutoApprovedPrompt,
} from "./continue_building";

const input = { chatId: 7, appId: 3, prompt: "Continue building it." };

beforeEach(() => {
  mocks.waitForChatActorIdle.mockReset().mockResolvedValue(false);
  mocks.getChatLastCompletionOutcome.mockReset().mockReturnValue("completed");
  mocks.dispatchChatIntentAndWait.mockReset().mockResolvedValue("accepted");
  mocks.findApp.mockReset().mockResolvedValue({ substratPhase: "build" });
});

describe("continueBuildingAfterTurn", () => {
  it("starts the build turn in the same chat once the design turn ends", async () => {
    await expect(continueBuildingAfterTurn(input)).resolves.toBe("dispatched");
    expect(mocks.waitForChatActorIdle).toHaveBeenCalledWith(7);
    const intent = mocks.dispatchChatIntentAndWait.mock.calls[0][0];
    expect(intent).toMatchObject({
      chatId: 7,
      appId: 3,
      prompt: "Continue building it.",
      invocationRef: { kind: "chat-stream", entityKey: 7 },
    });
    expect(intent.intentId).toMatch(/^substrat-build:7:/);
    expect(intent.payloadHash).toEqual(expect.any(String));
    expect(intent.owner).toBeUndefined();
  });

  it("starts nothing after the user stopped the design turn", async () => {
    mocks.getChatLastCompletionOutcome.mockReturnValue("cancelled");
    await expect(continueBuildingAfterTurn(input)).resolves.toBe("skipped");
    expect(mocks.dispatchChatIntentAndWait).not.toHaveBeenCalled();
  });

  it("starts nothing when the app is no longer in its build phase", async () => {
    mocks.findApp.mockResolvedValue({ substratPhase: "design" });
    await expect(continueBuildingAfterTurn(input)).resolves.toBe("skipped");
    expect(mocks.dispatchChatIntentAndWait).not.toHaveBeenCalled();
  });

  it("starts one build turn per chat however often it is asked", async () => {
    let finishTurn: () => void = () => undefined;
    mocks.waitForChatActorIdle.mockReturnValue(
      new Promise<boolean>((resolve) => {
        finishTurn = () => resolve(false);
      }),
    );
    const first = continueBuildingAfterTurn(input);
    await expect(continueBuildingAfterTurn(input)).resolves.toBe("skipped");
    finishTurn();
    await expect(first).resolves.toBe("dispatched");
    expect(mocks.dispatchChatIntentAndWait).toHaveBeenCalledTimes(1);
  });

  it("never throws into the tool that scheduled it", async () => {
    mocks.dispatchChatIntentAndWait.mockRejectedValue(new Error("disposed"));
    await expect(continueBuildingAfterTurn(input)).resolves.toBe("skipped");
  });
});

describe("substratAutoApprovedPrompt", () => {
  it("says what Dyad generated and what is left to do first", () => {
    const prompt = substratAutoApprovedPrompt({
      digest: "e3ed",
      generated: ["src/migrations.ts: the migration"],
      problems: ["app/src/screens.generated.tsx: no list operation"],
    });
    expect(prompt).toContain(
      "Dyad approved the design automatically (digest e3ed)",
    );
    expect(prompt).toContain("- src/migrations.ts: the migration");
    expect(prompt).toContain(
      "do them first:\n- app/src/screens.generated.tsx: no list operation",
    );
  });
});
