import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ExternalLink, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSubstratDomain } from "@/hooks/useSubstratPublish";
import {
  ipc,
  type SubstratDomainResult,
  type SubstratPublishState,
  type SubstratSetting,
} from "@/ipc/types";
import { SUBSTRAT_DOMAIN } from "@/ipc/types/substrat";

const open = (url: string) => void ipc.system.openExternalUrl(url);

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * A published app's install: the link to install it, and once installed,
 * its settings and domains.
 */
export function SubstratInstallSection({
  appId,
  state,
}: {
  appId: number;
  state: SubstratPublishState;
}) {
  const { t } = useTranslation("home");
  const { install } = state;

  if (!install) {
    const target = state.installUrl ?? state.dashboardUrl;
    const name = state.catalogName ?? state.slug ?? "";
    return (
      <div className="space-y-2 text-sm" data-testid="substrat-not-installed">
        <p className="text-muted-foreground">
          {t("substratPublish.notInstalled", { name })}
        </p>
        {target && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="substrat-install"
            onClick={() => open(target)}
          >
            <ExternalLink className="size-4" aria-hidden="true" />
            {state.installUrl
              ? t("substratPublish.install")
              : t("substratPublish.openDashboard")}
          </Button>
        )}
        {state.installUrl && (
          <p className="text-xs text-muted-foreground">
            {t("substratPublish.installHelp", { name, slug: state.slug })}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap gap-2">
        {state.url && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => open(state.url!)}
          >
            <ExternalLink className="size-4" aria-hidden="true" />
            {t("substratPublish.openApp")}
          </Button>
        )}
        {install.dashboardUrl && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="substrat-open-install"
            onClick={() => open(install.dashboardUrl!)}
          >
            <ExternalLink className="size-4" aria-hidden="true" />
            {t("substratPublish.openInDashboard")}
          </Button>
        )}
      </div>
      <SettingsList
        settings={state.settings}
        settingsUrl={install.settingsUrl}
      />
      <DomainList appId={appId} state={state} />
    </div>
  );
}

function SettingsList({
  settings,
  settingsUrl,
}: {
  settings: SubstratSetting[];
  settingsUrl: string | null;
}) {
  const { t } = useTranslation("home");
  return (
    <section className="space-y-2" data-testid="substrat-settings">
      <h3 className="font-medium">{t("substratPublish.settingsTitle")}</h3>
      {settings.length === 0 ? (
        <p className="text-muted-foreground">
          {t("substratPublish.noSettings")}
        </p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {settings.map((setting) => (
            <li
              key={setting.key}
              className="flex items-start justify-between gap-3 px-3 py-2"
            >
              <div className="min-w-0">
                <p className="truncate">
                  {setting.label ?? setting.key}
                  {setting.required && (
                    <span className="ml-2 text-xs text-muted-foreground">
                      {t("substratPublish.settingRequired")}
                    </span>
                  )}
                </p>
                <p className="truncate font-mono text-xs text-muted-foreground">
                  {setting.key}
                </p>
              </div>
              <SettingValue setting={setting} />
            </li>
          ))}
        </ul>
      )}
      {settingsUrl && (
        <div className="space-y-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="substrat-edit-settings"
            onClick={() => open(settingsUrl)}
          >
            <ExternalLink className="size-4" aria-hidden="true" />
            {t("substratPublish.editSettings")}
          </Button>
          <p className="text-xs text-muted-foreground">
            {t("substratPublish.settingsHelp")}
          </p>
        </div>
      )}
    </section>
  );
}

function SettingValue({ setting }: { setting: SubstratSetting }) {
  const { t } = useTranslation("home");
  if (!setting.set) {
    return (
      <span
        className={`shrink-0 text-xs ${setting.required ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground"}`}
      >
        {t("substratPublish.settingNotSet")}
      </span>
    );
  }
  if (setting.secret || setting.value === null) {
    return (
      <span className="shrink-0 text-xs text-muted-foreground">
        {t("substratPublish.settingSecretSet")}
      </span>
    );
  }
  return (
    <span
      className="max-w-[50%] shrink-0 truncate font-mono text-xs"
      title={setting.value}
    >
      {setting.value}
    </span>
  );
}

function DomainList({
  appId,
  state,
}: {
  appId: number;
  state: SubstratPublishState;
}) {
  const { t } = useTranslation("home");
  const domain = useSubstratDomain(appId);
  const [input, setInput] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const [result, setResult] = useState<SubstratDomainResult | null>(null);
  const candidate = input.trim().toLowerCase();
  const valid = SUBSTRAT_DOMAIN.test(candidate);
  const busy = domain.isPending;

  const run = (request: Parameters<typeof domain.mutate>[0]) => {
    setResult(null);
    domain.mutate(request, {
      onSuccess: (outcome) => {
        setResult(outcome);
        setRemoving(null);
        if (request.kind === "add" && outcome.ok) setInput("");
      },
    });
  };

  return (
    <section className="space-y-2" data-testid="substrat-domains">
      <h3 className="font-medium">{t("substratPublish.domainsTitle")}</h3>
      <ul className="divide-y rounded-lg border">
        {state.hostnames.map((host) => (
          <li
            key={host.hostname}
            className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
          >
            <div className="min-w-0">
              <button
                type="button"
                className="truncate font-mono text-xs underline-offset-2 hover:underline"
                onClick={() => open(`https://${host.hostname}`)}
              >
                {host.hostname}
              </button>
              <p className="text-xs text-muted-foreground">
                {host.status === "active"
                  ? t("substratPublish.domainActive")
                  : t("substratPublish.domainPending", {
                      status: host.status,
                    })}
                {host.canonical && ` · ${t("substratPublish.domainPrimary")}`}
              </p>
            </div>
            {host.custom && (
              <div className="flex gap-1">
                {removing === host.hostname ? (
                  <>
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      data-testid="substrat-domain-confirm-remove"
                      disabled={busy}
                      onClick={() =>
                        run({ kind: "remove", hostname: host.hostname })
                      }
                    >
                      {t("substratPublish.domainConfirmRemove")}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() => setRemoving(null)}
                    >
                      {t("substratPublish.domainCancel")}
                    </Button>
                  </>
                ) : (
                  <>
                    {host.status !== "active" && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        data-testid="substrat-domain-check"
                        disabled={busy}
                        onClick={() =>
                          run({ kind: "check", hostname: host.hostname })
                        }
                      >
                        {t("substratPublish.domainCheck")}
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      data-testid="substrat-domain-remove"
                      disabled={busy}
                      onClick={() => setRemoving(host.hostname)}
                    >
                      {t("substratPublish.domainRemove")}
                    </Button>
                  </>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid && !busy) run({ kind: "add", domain: candidate });
        }}
      >
        <input
          data-testid="substrat-domain-input"
          aria-label={t("substratPublish.domainAdd")}
          className="h-8 min-w-0 flex-1 rounded-lg border border-input bg-transparent px-3 font-mono text-xs dark:bg-input/30"
          placeholder="todo.example.com"
          value={input}
          disabled={busy}
          spellCheck={false}
          onChange={(event) => setInput(event.target.value)}
        />
        <Button
          type="submit"
          size="sm"
          data-testid="substrat-domain-add"
          disabled={busy || !valid}
        >
          {busy && (
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          )}
          {t("substratPublish.domainAdd")}
        </Button>
      </form>
      <p
        className={`text-xs ${candidate && !valid ? "text-destructive" : "text-muted-foreground"}`}
      >
        {t("substratPublish.domainHelp")}
      </p>
      {result && !busy && (
        <div className="space-y-1">
          {!result.ok && (
            <p className="text-destructive">
              {t("substratPublish.domainFailed")}
            </p>
          )}
          {result.output && (
            <pre
              className="max-h-48 overflow-auto whitespace-pre-wrap rounded bg-muted p-2 text-xs"
              data-testid="substrat-domain-output"
            >
              {result.output}
            </pre>
          )}
        </div>
      )}
      {domain.error && !busy && (
        <p className="text-destructive">{errorText(domain.error)}</p>
      )}
    </section>
  );
}
