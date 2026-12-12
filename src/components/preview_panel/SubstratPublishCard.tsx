import { useState } from "react";
import { useTranslation } from "react-i18next";
import { CheckCircle2, ExternalLink, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  useSubstratAcknowledge,
  useSubstratPublish,
  useSubstratPublishState,
  useSubstratSignIn,
} from "@/hooks/useSubstratPublish";
import { ipc, type SubstratPublishResult } from "@/ipc/types";
import { SUBSTRAT_SLUG } from "@/ipc/types/substrat";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Publishing a Substrat app: sign in, pick a workspace, push, acknowledge. */
export function SubstratPublishCard({ appId }: { appId: number }) {
  const { t } = useTranslation("home");
  const state = useSubstratPublishState(appId, true);
  const signIn = useSubstratSignIn(appId);
  const publish = useSubstratPublish(appId);
  const acknowledge = useSubstratAcknowledge(appId);
  const [chosen, setChosen] = useState("");
  // Until the first publish pins it, the slug can still be chosen.
  const [slugInput, setSlugInput] = useState<string | null>(null);
  const [result, setResult] = useState<SubstratPublishResult | null>(null);
  const data = state.data;
  const busy = publish.isPending || acknowledge.isPending;
  const workspace = data?.workspace ?? chosen;
  const workspaceName =
    data?.workspaces.find((w) => w.id === workspace)?.name ?? workspace;
  const pinned = Boolean(data?.workspace);
  const slug = pinned ? data?.slug : (slugInput ?? data?.slug ?? "");
  const slugValid = Boolean(slug && SUBSTRAT_SLUG.test(slug));
  const mutationError = publish.error ?? acknowledge.error ?? signIn.error;

  const open = (url: string) => void ipc.system.openExternalUrl(url);

  let body: React.ReactNode;
  if (state.isLoading) {
    body = (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" aria-hidden="true" />
        {t("substratPublish.loading")}
      </p>
    );
  } else if (state.error || !data) {
    body = (
      <p className="text-sm text-destructive">
        {t("substratPublish.loadError")} {errorText(state.error)}
      </p>
    );
  } else if (!data.signedIn) {
    body = (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          {data.error
            ? t("substratPublish.sessionExpired")
            : t("substratPublish.signedOut")}
        </p>
        <Button
          type="button"
          data-testid="substrat-sign-in"
          disabled={signIn.isPending}
          onClick={() => signIn.mutate()}
        >
          {signIn.isPending && (
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          )}
          {signIn.isPending
            ? t("substratPublish.signingIn")
            : t("substratPublish.signIn")}
        </Button>
      </div>
    );
  } else {
    body = (
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">
          {t("substratPublish.signedInAs", { account: data.account })}
        </p>

        {pinned ? (
          <p className="text-sm">
            {t("substratPublish.pinnedWorkspace", {
              slug: data.slug,
              workspace: workspaceName,
            })}
          </p>
        ) : (
          <div className="space-y-3">
            <div className="space-y-2">
              <label
                htmlFor="substrat-slug"
                className="block text-sm font-medium"
              >
                {t("substratPublish.slug")}
              </label>
              <input
                id="substrat-slug"
                data-testid="substrat-slug"
                className="h-9 w-full rounded-lg border border-input bg-transparent px-3 font-mono text-sm dark:bg-input/30"
                value={slug ?? ""}
                disabled={busy}
                spellCheck={false}
                onChange={(event) =>
                  setSlugInput(event.target.value.trim().toLowerCase())
                }
              />
              <p
                className={`text-xs ${slug && !slugValid ? "text-destructive" : "text-muted-foreground"}`}
              >
                {t("substratPublish.slugHelp")}
              </p>
            </div>
            <div className="space-y-2">
              <label
                htmlFor="substrat-workspace"
                className="block text-sm font-medium"
              >
                {t("substratPublish.workspace")}
              </label>
              <select
                id="substrat-workspace"
                data-testid="substrat-workspace"
                className="h-9 w-full rounded-lg border border-input bg-transparent px-3 text-sm dark:bg-input/30"
                value={chosen}
                disabled={busy}
                onChange={(event) => setChosen(event.target.value)}
              >
                <option value="">{t("substratPublish.chooseWorkspace")}</option>
                {data.workspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({w.id})
                  </option>
                ))}
              </select>
              <p className="text-xs text-muted-foreground">
                {t("substratPublish.firstPublishNote", { slug })}
              </p>
            </div>
          </div>
        )}

        {data.live ? (
          <div className="space-y-2 text-sm">
            <p className="flex items-center gap-2">
              <CheckCircle2
                className="size-4 text-green-600"
                aria-hidden="true"
              />
              {t("substratPublish.live", { version: data.live.version })}
            </p>
            {data.url ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => open(data.url!)}
              >
                <ExternalLink className="size-4" aria-hidden="true" />
                {t("substratPublish.openApp")}
              </Button>
            ) : (
              <div className="space-y-2">
                <p className="text-muted-foreground">
                  {t("substratPublish.notInstalled")}
                </p>
                {data.dashboardUrl && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => open(data.dashboardUrl!)}
                  >
                    <ExternalLink className="size-4" aria-hidden="true" />
                    {t("substratPublish.openDashboard")}
                  </Button>
                )}
              </div>
            )}
          </div>
        ) : (
          data.workspace && (
            <p className="text-sm text-muted-foreground">
              {t("substratPublish.notPublished")}
            </p>
          )
        )}

        {data.review && (
          <div
            className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/30"
            data-testid="substrat-review"
          >
            <p className="text-sm font-medium">
              {t("substratPublish.waitingTitle", {
                version: data.review.version,
              })}
            </p>
            <p className="text-xs text-muted-foreground">
              {t("substratPublish.waitingHelp")}
            </p>
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded bg-background p-2 text-xs">
              {data.review.text}
            </pre>
            <Button
              type="button"
              data-testid="substrat-acknowledge"
              disabled={busy}
              onClick={() =>
                acknowledge.mutate(
                  {
                    versionId: data.review!.versionId,
                    review: data.review!.review,
                  },
                  { onSuccess: setResult },
                )
              }
            >
              {acknowledge.isPending && (
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              )}
              {acknowledge.isPending
                ? t("substratPublish.publishing")
                : t("substratPublish.acknowledge")}
            </Button>
          </div>
        )}

        <Button
          type="button"
          className="w-full"
          data-testid="substrat-publish"
          disabled={busy || !workspace || !slugValid}
          onClick={() => {
            setResult(null);
            publish.mutate(
              pinned ? { workspace } : { workspace, slug: slug! },
              { onSuccess: setResult },
            );
          }}
        >
          {publish.isPending && (
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          )}
          {publish.isPending
            ? t("substratPublish.publishing")
            : workspace && !data.workspace
              ? t("substratPublish.publishTo", { workspace: workspaceName })
              : t("substratPublish.publish")}
        </Button>

        {result?.outcome === "published" && !busy && (
          <p className="text-sm text-green-700 dark:text-green-400">
            {t("substratPublish.published")}
          </p>
        )}
        {result?.outcome === "failed" && !busy && (
          <div className="space-y-1">
            <p className="text-sm text-destructive">
              {t("substratPublish.failed")}
            </p>
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded bg-muted p-2 text-xs">
              {result.output}
            </pre>
          </div>
        )}
      </div>
    );
  }

  return (
    <Card data-testid="publish-substrat-card">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center justify-between gap-2">
          {t("substratPublish.title")}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={t("substratPublish.refresh")}
            disabled={state.isFetching || busy}
            onClick={() => void state.refetch()}
          >
            <RefreshCw
              className={`size-4 ${state.isFetching ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
          </Button>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-gray-600 dark:text-gray-400">
          {t("substratPublish.description")}
        </p>
        {body}
        {mutationError && !busy && (
          <p className="text-sm text-destructive">{errorText(mutationError)}</p>
        )}
      </CardContent>
    </Card>
  );
}
