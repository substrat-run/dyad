import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import log from "electron-log";
import { db } from "@/db";
import { apps } from "@/db/schema";
import { computeChatTurnPayloadHash } from "@/ipc/utils/chat_turn_intent_hash";

const logger = log.scope("substrat_continue_building");

/** Chats with a build turn already waiting for the design turn to end. */
const scheduled = new Set<number>();

/** The message that starts the build turn after an automatic approval. */
export function substratAutoApprovedPrompt({
  digest,
  generated,
  problems,
}: {
  digest: string;
  generated: string[];
  problems: string[];
}): string {
  const parts = [
    `Dyad approved the design automatically (digest ${digest}). Continue building it: build what I asked for that the generated screens don't do yet. If they already do everything I asked for, check that the app works, say so in a sentence or two, and stop.`,
  ];
  if (generated.length > 0) {
    parts.push(
      `Dyad generated, and committed, from the approved design:\n${generated
        .map((line) => `- ${line}`)
        .join("\n")}`,
    );
  }
  if (problems.length > 0) {
    parts.push(
      `Dyad couldn't finish these; do them first:\n${problems
        .map((line) => `- ${line}`)
        .join("\n")}`,
    );
  }
  return parts.join("\n\n");
}

/**
 * Once the design turn that approved the design ends, start the build turn
 * in the same chat, as the Spec tab does after a manual approval. Nothing
 * starts when that turn was stopped or failed (a turn nobody expected must
 * not follow a Stop), or when the app is no longer in its build phase.
 */
export async function continueBuildingAfterTurn({
  chatId,
  appId,
  prompt,
}: {
  chatId: number;
  appId: number;
  prompt: string;
}): Promise<"dispatched" | "skipped"> {
  if (scheduled.has(chatId)) return "skipped";
  scheduled.add(chatId);
  try {
    // Loaded here: the chat actor service reaches the agent's tool list,
    // which holds the tool that calls this.
    const {
      dispatchChatIntentAndWait,
      getChatLastCompletionOutcome,
      waitForChatActorIdle,
    } = await import("@/ipc/services/chat_actor_service");
    await waitForChatActorIdle(chatId);
    if (getChatLastCompletionOutcome(chatId) !== "completed") {
      logger.info(
        `Chat ${chatId}: the design turn didn't complete; not building`,
      );
      return "skipped";
    }
    const app = await db.query.apps.findFirst({ where: eq(apps.id, appId) });
    if (app?.substratPhase !== "build") return "skipped";

    const operationId = randomUUID();
    const withoutHash = {
      schemaVersion: 1 as const,
      intentId: `substrat-build:${chatId}:${operationId}`,
      chatId,
      appId,
      invocationRef: {
        kind: "chat-stream" as const,
        entityKey: chatId,
        operationId,
      },
      prompt,
      selectedComponents: [],
    };
    const result = await dispatchChatIntentAndWait({
      ...withoutHash,
      payloadHash: computeChatTurnPayloadHash(withoutHash),
    });
    logger.info(`Chat ${chatId}: build turn ${result}`);
    return result === "accepted" ? "dispatched" : "skipped";
  } catch (error) {
    logger.warn(`Chat ${chatId}: couldn't start the build turn`, error);
    return "skipped";
  } finally {
    scheduled.delete(chatId);
  }
}
