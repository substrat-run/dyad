import { eq } from "drizzle-orm";
import log from "electron-log";
import { db } from "@/db";
import { apps } from "@/db/schema";
import { DyadError, DyadErrorKind } from "@/errors/dyad_error";
import { getDyadAppPath } from "@/paths/paths";
import { approveSubstratDesign, readSubstratSpec } from "@/substrat/spec";
import { substratContracts } from "../types/substrat";
import {
  appOperationCoordinator,
  readAppResource,
} from "../services/app_operation_coordinator";
import {
  beginAppChatActorMutation,
  hasActiveAppChatActors,
} from "../services/chat_actor_service";
import {
  blockNewStreamsForApp,
  hasActiveStreamsForApp,
} from "./chat_stream_handlers";
import { createTypedHandler } from "./base";

const logger = log.scope("substrat_handlers");

async function getSubstratApp(appId: number) {
  const app = await db.query.apps.findFirst({ where: eq(apps.id, appId) });
  if (!app) {
    throw new DyadError("App not found", DyadErrorKind.NotFound);
  }
  if (app.appType !== "substrat") {
    throw new DyadError(
      "This app isn't a Substrat app.",
      DyadErrorKind.Validation,
    );
  }
  return app;
}

export function registerSubstratHandlers() {
  createTypedHandler(substratContracts.getSpec, async (_, { appId }) => {
    const app = await getSubstratApp(appId);
    // Regenerating the artifacts writes generated files in the working tree.
    return appOperationCoordinator.run(
      {
        appId,
        operation: "substrat-read-spec",
        resources: [readAppResource("app-path"), "repository-worktree"],
      },
      () =>
        readSubstratSpec({
          appPath: getDyadAppPath(app.path),
          phase: app.substratPhase ?? null,
        }),
    );
  });

  createTypedHandler(substratContracts.approveDesign, async (_, input) => {
    const { appId, digest } = input;
    const by = input.by.trim();
    const why = input.why.trim();
    const app = await getSubstratApp(appId);

    // A turn changing the model while the approval commits would approve a
    // design nobody read, so no turn may run, or start, until it's done.
    const releaseStreamAdmission = blockNewStreamsForApp(appId);
    let releaseActorAdmission: (() => void) | undefined;
    try {
      releaseActorAdmission = await beginAppChatActorMutation(appId);
      const [hasActorStream, hasLegacyStream] = await Promise.all([
        hasActiveAppChatActors(appId),
        hasActiveStreamsForApp(appId),
      ]);
      if (hasActorStream || hasLegacyStream) {
        throw new DyadError(
          "Wait for the AI to finish, or stop it, before approving the design.",
          DyadErrorKind.Precondition,
        );
      }
      const { commitHash, generated, problems } =
        await appOperationCoordinator.run(
          {
            appId,
            operation: "substrat-approve-design",
            resources: [readAppResource("app-path"), "repository"],
            refuseWhenRecording: "approve the design",
          },
          () =>
            approveSubstratDesign({
              appPath: getDyadAppPath(app.path),
              digest,
              by,
              why,
            }),
        );
      await db
        .update(apps)
        .set({ substratPhase: "build" })
        .where(eq(apps.id, appId));
      logger.info(`Approved design ${digest} of app ${appId} (${commitHash})`);
      return {
        digest,
        commitHash,
        phase: "build" as const,
        generated,
        problems,
      };
    } finally {
      releaseActorAdmission?.();
      releaseStreamAdmission();
    }
  });
}
