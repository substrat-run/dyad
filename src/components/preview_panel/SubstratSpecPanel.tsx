import { useState } from "react";
import { useAtomValue } from "jotai";
import { useTranslation } from "react-i18next";
import { CheckCircle2, Loader2, RefreshCw } from "lucide-react";
import { selectedAppIdAtom } from "@/atoms/appAtoms";
import { selectedChatIdAtom } from "@/atoms/chatAtoms";
import { VanillaMarkdownParser } from "@/components/chat/DyadMarkdownParser";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useLoadApp } from "@/hooks/useLoadApp";
import { useRunApp } from "@/hooks/useRunApp";
import { useStreamChat } from "@/hooks/useStreamChat";
import {
  useApproveSubstratDesign,
  useSubstratSpec,
} from "@/hooks/useSubstratSpec";
import type { SubstratApiOperation, SubstratSpec } from "@/ipc/types";
import { showError, showSuccess } from "@/lib/toast";

type SpecTab = "concept" | "model" | "permissions" | "api" | "delta";

/**
 * The generated-region markers and the "generated, don't edit" banners are
 * HTML comments, which the markdown renderer would print as text.
 */
export function withoutHtmlComments(markdown: string): string {
  return markdown.replace(/<!--[\s\S]*?-->/g, "").trim();
}

function Markdown({ content }: { content: string }) {
  return (
    <div className="prose dark:prose-invert prose-sm max-w-none">
      <VanillaMarkdownParser content={withoutHtmlComments(content)} />
    </div>
  );
}

export function SubstratSpecPanel() {
  const { t } = useTranslation("home");
  const appId = useAtomValue(selectedAppIdAtom);
  const { app } = useLoadApp(appId);
  const spec = useSubstratSpec(appId, app?.appType === "substrat");
  const [tab, setTab] = useState<SpecTab>("concept");

  const phase = spec.data?.phase ?? app?.substratPhase ?? null;

  return (
    <div
      className="flex h-full flex-col overflow-hidden"
      data-testid="substrat-spec-panel"
    >
      <div className="flex items-center gap-2 border-b px-4 py-2">
        <h2 className="text-sm font-semibold">{t("substratSpec.title")}</h2>
        {phase && (
          <Badge variant="secondary">
            {phase === "design"
              ? t("substratSpec.phaseDesign")
              : t("substratSpec.phaseBuild")}
          </Badge>
        )}
        <div className="flex-1" />
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void spec.refetch()}
          disabled={spec.isFetching}
          data-testid="substrat-spec-refresh"
        >
          <RefreshCw
            size={14}
            className={spec.isFetching ? "animate-spin" : undefined}
          />
          {t("substratSpec.refresh")}
        </Button>
      </div>

      {spec.isPending ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
          {spec.isFetching && <Loader2 size={16} className="animate-spin" />}
          {t("substratSpec.loading")}
        </div>
      ) : spec.isError ? (
        <div className="p-4 text-sm">
          <p className="font-medium">{t("substratSpec.loadError")}</p>
          <pre className="mt-2 whitespace-pre-wrap text-xs text-muted-foreground">
            {spec.error.message}
          </pre>
        </div>
      ) : (
        <Tabs
          value={tab}
          onValueChange={(value) => setTab(value as SpecTab)}
          className="flex min-h-0 flex-1 flex-col"
        >
          <TabsList className="mx-4 mt-3 self-start">
            <TabsTrigger value="concept">
              {t("substratSpec.tabs.concept")}
            </TabsTrigger>
            <TabsTrigger value="model">
              {t("substratSpec.tabs.model")}
            </TabsTrigger>
            <TabsTrigger value="permissions">
              {t("substratSpec.tabs.permissions")}
            </TabsTrigger>
            {spec.data.api && (
              <TabsTrigger value="api">
                {t("substratSpec.tabs.api")}
              </TabsTrigger>
            )}
            <TabsTrigger value="delta" data-testid="substrat-spec-delta-tab">
              {t("substratSpec.tabs.delta")}
            </TabsTrigger>
          </TabsList>
          <div className="min-h-0 flex-1 overflow-auto p-4">
            <TabsContent value="concept">
              {spec.data.concept ? (
                <Markdown content={spec.data.concept} />
              ) : (
                <Missing />
              )}
            </TabsContent>
            <TabsContent value="model" className="h-full">
              {spec.data.modelHtml ? (
                <iframe
                  title={t("substratSpec.tabs.model")}
                  // The page has no scripts: nothing in it may run.
                  sandbox=""
                  srcDoc={spec.data.modelHtml}
                  className="h-full min-h-[480px] w-full rounded-md border"
                />
              ) : (
                <p className="text-sm text-muted-foreground">
                  {t("substratSpec.modelUnavailable")}
                </p>
              )}
            </TabsContent>
            <TabsContent value="permissions">
              {spec.data.permissions ? (
                <Markdown content={spec.data.permissions} />
              ) : (
                <Missing />
              )}
            </TabsContent>
            {spec.data.api && (
              <TabsContent value="api">
                <ApiTable operations={spec.data.api} />
              </TabsContent>
            )}
            <TabsContent value="delta">
              {appId !== null && <Delta appId={appId} spec={spec.data} />}
            </TabsContent>
          </div>
        </Tabs>
      )}
    </div>
  );
}

function Missing() {
  const { t } = useTranslation("home");
  return (
    <p className="text-sm text-muted-foreground">{t("substratSpec.missing")}</p>
  );
}

function ApiTable({ operations }: { operations: SubstratApiOperation[] }) {
  return (
    <table className="w-full text-left text-sm">
      <tbody>
        {operations.map((operation) => (
          <tr
            key={`${operation.method} ${operation.path}`}
            className="border-b last:border-0"
          >
            <td className="py-1.5 pr-3 font-mono text-xs font-semibold">
              {operation.method}
            </td>
            <td className="py-1.5 pr-3 font-mono text-xs">{operation.path}</td>
            <td className="py-1.5 text-muted-foreground">
              {operation.summary}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Delta({ appId, spec }: { appId: number; spec: SubstratSpec }) {
  const { t } = useTranslation("home");
  const { plan } = spec;

  if (!plan.ok) {
    return (
      <div className="text-sm" data-testid="substrat-spec-plan-failed">
        <p className="font-medium">
          {t("substratSpec.planFailed", { step: plan.step })}
        </p>
        <pre className="mt-2 whitespace-pre-wrap rounded-md bg-muted p-3 text-xs">
          {plan.output}
        </pre>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {plan.approvable ? (
        <p className="text-xs text-muted-foreground">
          {t("substratSpec.deltaSummary", {
            digest: plan.digest,
            bump: plan.bump,
          })}
        </p>
      ) : (
        <p
          className="flex items-center gap-2 text-sm text-muted-foreground"
          data-testid="substrat-spec-nothing-to-approve"
        >
          <CheckCircle2 size={16} />
          {t("substratSpec.nothingToApprove")}
        </p>
      )}
      <Markdown content={plan.markdown} />
      {plan.approvable && (
        <ApproveForm
          // A new digest is a different delta: start the form over.
          key={plan.digest}
          appId={appId}
          digest={plan.digest}
          defaultApprover={spec.defaultApprover}
        />
      )}
    </div>
  );
}

/** What the chat is told once the user approves the design in the Spec tab. */
export function substratApprovedPrompt({
  digest,
  generated,
  problems,
}: {
  digest: string;
  generated: string[];
  problems: string[];
}): string {
  const parts = [
    `I approved the design in the Spec tab (digest ${digest}). Continue building it.`,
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

function ApproveForm({
  appId,
  digest,
  defaultApprover,
}: {
  appId: number;
  digest: string;
  defaultApprover: string | null;
}) {
  const { t } = useTranslation("home");
  const [by, setBy] = useState(defaultApprover ?? "");
  const [why, setWhy] = useState("");
  const approve = useApproveSubstratDesign();
  const chatId = useAtomValue(selectedChatIdAtom);
  const { streamMessage } = useStreamChat({ hasChatId: false });
  const { restartApp } = useRunApp();
  const canApprove =
    by.trim().length > 0 && why.trim().length > 0 && !approve.isPending;

  return (
    <form
      className="space-y-3 rounded-lg border p-4"
      data-testid="substrat-approve-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!canApprove) return;
        approve.mutate(
          { appId, digest, by: by.trim(), why: why.trim() },
          {
            onSuccess: (result) => {
              showSuccess(t("substratSpec.approved"));
              // The running worker doesn't load the new operations and
              // migration Dyad just generated until it starts again.
              void restartApp({ appId });
              // Approving is the go-ahead: the agent waits for it, so pick
              // the build up where it stopped instead of making the user ask.
              if (chatId) {
                streamMessage({
                  prompt: substratApprovedPrompt(result),
                  chatId,
                  appId,
                });
              }
            },
            onError: (error) => showError(error),
          },
        );
      }}
    >
      <div>
        <h3 className="text-sm font-semibold">
          {t("substratSpec.approveTitle")}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("substratSpec.approveHelp")}
        </p>
      </div>
      <div className="space-y-1">
        <Label htmlFor="substrat-approver">
          {t("substratSpec.approverLabel")}
        </Label>
        <Input
          id="substrat-approver"
          value={by}
          maxLength={200}
          onChange={(event) => setBy(event.target.value)}
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor="substrat-approval-reason">
          {t("substratSpec.reasonLabel")}
        </Label>
        <Textarea
          id="substrat-approval-reason"
          value={why}
          maxLength={4000}
          placeholder={t("substratSpec.reasonPlaceholder")}
          onChange={(event) => setWhy(event.target.value)}
        />
      </div>
      <Button
        type="submit"
        disabled={!canApprove}
        data-testid="substrat-approve-button"
      >
        {approve.isPending && <Loader2 size={14} className="animate-spin" />}
        {approve.isPending
          ? t("substratSpec.approving")
          : t("substratSpec.approve")}
      </Button>
    </form>
  );
}
