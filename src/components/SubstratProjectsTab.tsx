import { useNavigate } from "@tanstack/react-router";
import { useSetAtom } from "jotai";
import { Download, Loader2, LogIn, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { selectedAppIdAtom } from "@/atoms/appAtoms";
import { Button } from "@/components/ui/button";
import { useLoadApps } from "@/hooks/useLoadApps";
import { useSelectChat } from "@/hooks/useSelectChat";
import {
  useImportSubstratProject,
  useSubstratProjects,
  useSubstratProjectsSignIn,
} from "@/hooks/useSubstratProjects";
import type { SubstratProject } from "@/ipc/types";
import { showError, showSuccess } from "@/lib/toast";

/**
 * The apps the user has on Substrat, in the Import dialog: open the ones
 * Dyad has, clone the ones pushed from GitHub.
 */
export function SubstratProjectsTab({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation("home");
  const projects = useSubstratProjects(true);
  const signIn = useSubstratProjectsSignIn();
  const importProject = useImportSubstratProject();
  const navigate = useNavigate();
  const setSelectedAppId = useSetAtom(selectedAppIdAtom);
  const { selectChat } = useSelectChat();
  const { refreshApps } = useLoadApps();

  const open = (appId: number) => {
    setSelectedAppId(appId);
    onDone();
    navigate({ to: "/app-details", search: { appId } });
  };

  const runImport = (project: SubstratProject) => {
    if (!project.gitRepo) return;
    importProject.mutate(
      {
        workspace: project.workspace,
        slug: project.slug,
        name: project.name,
        gitRepo: project.gitRepo,
      },
      {
        onSuccess: async ({ appId, chatId }) => {
          showSuccess(t("substratProjects.imported", { name: project.name }));
          onDone();
          selectChat({ chatId, appId });
          setSelectedAppId(appId);
          await refreshApps();
        },
        onError: (error) => showError(error.message),
      },
    );
  };

  const data = projects.data;
  const sourceOnly =
    data?.workspaces.some((ws) =>
      ws.projects.some((p) => p.dyadAppId === null && p.gitRepo === null),
    ) ?? false;

  return (
    <div className="space-y-4 py-4" data-testid="substrat-projects">
      <div className="flex items-start justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {t("substratProjects.description")}
        </p>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void projects.refetch()}
          disabled={projects.isFetching || signIn.isPending}
          data-testid="substrat-projects-refresh"
        >
          <RefreshCw
            className={projects.isFetching ? "animate-spin" : undefined}
          />
          {t("substratProjects.refresh")}
        </Button>
      </div>

      {projects.isLoading && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          {t("substratProjects.loading")}
        </p>
      )}

      {projects.isError && (
        <p className="text-sm text-destructive">
          {t("substratProjects.loadError")} {projects.error.message}
        </p>
      )}

      {data && !data.signedIn && (
        <div className="space-y-3" data-testid="substrat-projects-signed-out">
          <p className="text-sm">{t("substratProjects.signedOut")}</p>
          {data.error && (
            <p className="text-xs text-muted-foreground whitespace-pre-wrap">
              {data.error}
            </p>
          )}
          <Button
            onClick={() =>
              signIn.mutate(undefined, {
                onError: (error) => showError(error.message),
              })
            }
            disabled={signIn.isPending}
            data-testid="substrat-projects-sign-in"
          >
            {signIn.isPending ? (
              <Loader2 className="animate-spin" />
            ) : (
              <LogIn />
            )}
            {signIn.isPending
              ? t("substratProjects.signingIn")
              : t("substratProjects.signIn")}
          </Button>
        </div>
      )}

      {data?.signedIn && (
        <div className="space-y-4">
          {data.account && (
            <p className="text-xs text-muted-foreground">
              {t("substratProjects.signedInAs", { account: data.account })}
            </p>
          )}
          {data.workspaces.map((ws) => (
            <section key={ws.id} className="space-y-2">
              <h3 className="text-sm font-medium">{ws.name}</h3>
              {ws.error && (
                <p className="text-xs text-destructive whitespace-pre-wrap">
                  {ws.error}
                </p>
              )}
              {!ws.error && ws.projects.length === 0 && (
                <p className="text-xs text-muted-foreground">
                  {t("substratProjects.empty")}
                </p>
              )}
              <ul className="space-y-2">
                {ws.projects.map((project) => (
                  <ProjectRow
                    key={project.slug}
                    project={project}
                    importing={
                      importProject.isPending &&
                      importProject.variables?.slug === project.slug &&
                      importProject.variables?.workspace === project.workspace
                    }
                    busy={importProject.isPending}
                    onOpen={open}
                    onImport={runImport}
                  />
                ))}
              </ul>
            </section>
          ))}
          {sourceOnly && (
            <p
              className="text-xs text-muted-foreground"
              data-testid="substrat-projects-source-only-help"
            >
              {t("substratProjects.sourceOnlyHelp")}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function ProjectRow({
  project,
  importing,
  busy,
  onOpen,
  onImport,
}: {
  project: SubstratProject;
  importing: boolean;
  busy: boolean;
  onOpen: (appId: number) => void;
  onImport: (project: SubstratProject) => void;
}) {
  const { t } = useTranslation("home");
  const details = [
    project.slug,
    project.version &&
      t("substratProjects.version", { version: project.version }),
    project.liveVersion &&
      t("substratProjects.live", { version: project.liveVersion }),
    project.dyadAppId === null &&
      project.gitRepo &&
      t("substratProjects.fromRepo", { repo: project.gitRepo }),
  ].filter(Boolean);

  return (
    <li
      className="flex items-center justify-between gap-3 rounded-md border px-3 py-2"
      data-testid={`substrat-project-${project.slug}`}
    >
      <div className="min-w-0">
        <div className="truncate text-sm font-medium">{project.name}</div>
        <div className="truncate text-xs text-muted-foreground">
          {details.join(" · ")}
        </div>
      </div>
      {project.dyadAppId !== null ? (
        <Button
          size="sm"
          variant="outline"
          onClick={() => onOpen(project.dyadAppId!)}
          data-testid="substrat-project-open"
        >
          {t("substratProjects.open")}
        </Button>
      ) : project.gitRepo ? (
        <Button
          size="sm"
          onClick={() => onImport(project)}
          disabled={busy}
          data-testid="substrat-project-import"
        >
          {importing ? <Loader2 className="animate-spin" /> : <Download />}
          {importing
            ? t("substratProjects.importing")
            : t("substratProjects.importFromGithub")}
        </Button>
      ) : (
        <span
          className="shrink-0 text-xs text-muted-foreground"
          data-testid="substrat-project-source-only"
        >
          {t("substratProjects.sourceOnly")}
        </span>
      )}
    </li>
  );
}
