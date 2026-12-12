import { eq } from "drizzle-orm";
import log from "electron-log";
import { db } from "@/db";
import { apps, chats } from "@/db/schema";
import { DyadError, DyadErrorKind } from "@/errors/dyad_error";
import { readSettings } from "@/main/settings";
import { getDyadAppPath, isAppLocationAccessible } from "@/paths/paths";
import {
  sanitizeAppDisplayName,
  slugifyAppFolderName,
} from "@/shared/app_names";
import {
  cloneSubstratProject,
  findSubstratCliRunner,
  listSubstratProjects,
  matchDyadApp,
  readDyadSubstratApp,
  signInForProjects,
  type DyadSubstratApp,
} from "@/substrat/projects";
import { ensureSubstratApprovedRef } from "@/substrat/scaffold";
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
import { initialChatExecution } from "../utils/chat_execution_selection";
import { githubRemoteAuth } from "../utils/app_git_remote";
import {
  resolveUniqueAppName,
  resolveUniqueFolderName,
} from "../utils/app_name_resolution";
import { withLock } from "../utils/lock_utils";
import { getInitialChatModeForNewChat } from "./chat_mode_resolution";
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

/** The Substrat apps Dyad has: where their folders are, and their pins. */
async function dyadSubstratApps(): Promise<{
  paths: string[];
  pins: DyadSubstratApp[];
}> {
  const rows = await db.query.apps.findMany({
    where: eq(apps.appType, "substrat"),
  });
  const paths = rows.map((row) => getDyadAppPath(row.path));
  const pins = await Promise.all(
    rows.map((row, i) => readDyadSubstratApp(row.id, paths[i])),
  );
  return {
    paths,
    pins: pins.filter((pin): pin is DyadSubstratApp => pin !== null),
  };
}

async function readProjectList() {
  const { paths, pins } = await dyadSubstratApps();
  return listSubstratProjects({
    run: await findSubstratCliRunner(paths),
    dyadApps: pins,
  });
}

export function registerSubstratHandlers() {
  createTypedHandler(substratContracts.listProjects, () => readProjectList());

  createTypedHandler(substratContracts.signInForProjects, async () => {
    const { paths } = await dyadSubstratApps();
    await signInForProjects(await findSubstratCliRunner(paths));
    return readProjectList();
  });

  createTypedHandler(substratContracts.importProject, async (_, input) =>
    withLock(`substrat-import:${input.workspace}/${input.slug}`, async () => {
      if (!readSettings().enableSubstratApps) {
        throw new DyadError(
          'Substrat apps are an experiment. Turn on "Allow Substrat apps" in Settings → Experiments to bring one into Dyad.',
          DyadErrorKind.Precondition,
        );
      }
      const { pins } = await dyadSubstratApps();
      if (matchDyadApp(input, pins) !== null) {
        throw new DyadError(
          `Dyad already has "${input.slug}". Open it from your apps.`,
          DyadErrorKind.Conflict,
        );
      }

      const appName = await resolveUniqueAppName(
        sanitizeAppDisplayName(input.name),
      );
      const folderName = await resolveUniqueFolderName(
        slugifyAppFolderName(appName),
      );
      const appPath = getDyadAppPath(folderName);
      if (!isAppLocationAccessible(appPath)) {
        throw new DyadError(
          `The path ${appPath} is inaccessible. Please check your custom apps folder setting.`,
          DyadErrorKind.Precondition,
        );
      }

      const token = readSettings().githubAccessToken?.value;
      const { branch } = await cloneSubstratProject({
        gitRepo: input.gitRepo,
        slug: input.slug,
        workspace: input.workspace,
        appPath,
        auth: token ? githubRemoteAuth(token) : undefined,
      });
      // The design it was published with counts as approved: later changes
      // to the model are what the Spec tab asks about.
      await ensureSubstratApprovedRef(appPath);

      const [owner, repo] = input.gitRepo.split("/");
      const [app] = await db
        .insert(apps)
        .values({
          name: appName,
          path: folderName,
          appType: "substrat",
          substratPhase: "build",
          needsAppBlueprint: false,
          githubOrg: owner,
          githubRepo: repo,
          githubBranch: branch ?? "main",
        })
        .returning();
      const [chat] = await db
        .insert(chats)
        .values({
          appId: app.id,
          chatMode: await getInitialChatModeForNewChat(),
          ...(await initialChatExecution()),
        })
        .returning();
      logger.info(
        `Imported Substrat app ${input.workspace}/${input.slug} from github.com/${input.gitRepo} as app ${app.id}`,
      );
      return { appId: app.id, chatId: chat.id };
    }),
  );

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
