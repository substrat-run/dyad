import { eq } from "drizzle-orm";
import log from "electron-log";
import { db } from "@/db";
import { apps } from "@/db/schema";
import { DyadError, DyadErrorKind } from "@/errors/dyad_error";
import { getDyadAppPath } from "@/paths/paths";
import { approveSubstratDesign, readSubstratSpec } from "@/substrat/spec";
import {
  acknowledgeSubstratPromotion,
  changeSubstratDomain,
  preparePublish,
  pushToSubstrat,
  readPublishChanges,
  readPublishState,
  signInToSubstrat,
} from "@/substrat/publish";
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

/** Apps with a publish, acknowledgement or domain change in flight. */
const publishing = new Set<number>();

async function oneAtATime<T>(appId: number, work: () => Promise<T>) {
  if (publishing.has(appId)) {
    throw new DyadError(
      "Wait for the current Substrat action on this app to finish.",
      DyadErrorKind.Conflict,
    );
  }
  publishing.add(appId);
  try {
    return await work();
  } finally {
    publishing.delete(appId);
  }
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

  createTypedHandler(substratContracts.getPublishState, async (_, input) => {
    const app = await getSubstratApp(input.appId);
    return readPublishState(getDyadAppPath(app.path));
  });

  createTypedHandler(substratContracts.getPublishChanges, async (_, input) => {
    const app = await getSubstratApp(input.appId);
    return readPublishChanges(getDyadAppPath(app.path), input.versionId);
  });

  createTypedHandler(substratContracts.signIn, async (_, input) => {
    const app = await getSubstratApp(input.appId);
    return signInToSubstrat(getDyadAppPath(app.path));
  });

  createTypedHandler(substratContracts.publish, async (_, input) => {
    const { appId, workspace, slug } = input;
    const app = await getSubstratApp(appId);
    const appPath = getDyadAppPath(app.path);
    return oneAtATime(appId, async () => {
      // A turn changing files while the push uploads them would publish a
      // state nobody saw, so no turn may run, or start, until it's done.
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
            "Wait for the AI to finish, or stop it, before publishing.",
            DyadErrorKind.Precondition,
          );
        }
        await appOperationCoordinator.run(
          {
            appId,
            operation: "substrat-prepare-publish",
            resources: [readAppResource("app-path"), "repository"],
            refuseWhenRecording: "publish the app",
          },
          () => preparePublish({ appPath, workspace, slug }),
        );
        const result = await pushToSubstrat({ appPath, workspace });
        logger.info(`Published app ${appId} to Substrat: ${result.outcome}`);
        return result;
      } finally {
        releaseActorAdmission?.();
        releaseStreamAdmission();
      }
    });
  });

  createTypedHandler(substratContracts.acknowledge, async (_, input) => {
    const app = await getSubstratApp(input.appId);
    return oneAtATime(input.appId, async () => {
      const result = await acknowledgeSubstratPromotion({
        appPath: getDyadAppPath(app.path),
        versionId: input.versionId,
        review: input.review,
      });
      logger.info(
        `Acknowledged ${input.versionId} of app ${input.appId}: ${result.outcome}`,
      );
      return result;
    });
  });

  createTypedHandler(substratContracts.addDomain, async (_, input) => {
    const app = await getSubstratApp(input.appId);
    return oneAtATime(input.appId, () =>
      changeSubstratDomain({
        appPath: getDyadAppPath(app.path),
        action: { kind: "add", domain: input.domain },
      }),
    );
  });

  createTypedHandler(substratContracts.checkDomain, async (_, input) => {
    const app = await getSubstratApp(input.appId);
    return oneAtATime(input.appId, () =>
      changeSubstratDomain({
        appPath: getDyadAppPath(app.path),
        action: { kind: "check", hostname: input.hostname },
      }),
    );
  });

  createTypedHandler(substratContracts.removeDomain, async (_, input) => {
    const app = await getSubstratApp(input.appId);
    return oneAtATime(input.appId, () =>
      changeSubstratDomain({
        appPath: getDyadAppPath(app.path),
        action: { kind: "remove", hostname: input.hostname },
      }),
    );
  });
}
