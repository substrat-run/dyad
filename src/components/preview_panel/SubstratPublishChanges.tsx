import { useTranslation } from "react-i18next";
import { CheckCircle2, CircleDot } from "lucide-react";
import type { SubstratPublishChanges as Changes } from "@/ipc/types";

/** Whether the app has something `changes`' version doesn't. */
export function hasUnpublishedChanges(changes: Changes | undefined): boolean {
  return Boolean(
    changes?.known && (changes.commits.length > 0 || changes.uncommitted),
  );
}

/**
 * What the app has that the published (or waiting) version doesn't, or
 * that it has everything.
 */
export function SubstratPublishChanges({
  changes,
  version,
  waiting,
}: {
  changes: Changes | undefined;
  /** The compared version's number, e.g. `0.0.2`. */
  version: string;
  /** Whether that version is waiting for the user rather than live. */
  waiting: boolean;
}) {
  const { t } = useTranslation("home");
  if (!changes) return null;
  if (!changes.known) {
    return (
      <p
        className="text-xs text-muted-foreground"
        data-testid="substrat-changes-unknown"
      >
        {t("substratPublish.changesUnknown", { version })}
      </p>
    );
  }
  if (!hasUnpublishedChanges(changes)) {
    return (
      <p
        className="flex items-center gap-2 text-sm text-muted-foreground"
        data-testid="substrat-up-to-date"
      >
        <CheckCircle2 className="size-4" aria-hidden="true" />
        {waiting
          ? t("substratPublish.upToDateWaiting", { version })
          : t("substratPublish.upToDate", { version })}
      </p>
    );
  }
  return (
    <div
      className="space-y-1 rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm dark:border-blue-900 dark:bg-blue-950/30"
      data-testid="substrat-unpublished"
    >
      <p className="flex items-center gap-2 font-medium">
        <CircleDot className="size-4 text-blue-600" aria-hidden="true" />
        {waiting
          ? t("substratPublish.changesAfterWaiting", { version })
          : t("substratPublish.changesSince", { version })}
      </p>
      <ul className="space-y-0.5 pl-6 text-xs text-muted-foreground">
        {changes.commits.map((commit) => (
          <li key={commit.hash} className="truncate" title={commit.subject}>
            {commit.subject}
          </li>
        ))}
        {changes.moreCommits > 0 && (
          <li>
            {t("substratPublish.moreChanges", { count: changes.moreCommits })}
          </li>
        )}
        {changes.uncommitted && (
          <li>{t("substratPublish.uncommittedChanges")}</li>
        )}
      </ul>
    </div>
  );
}
