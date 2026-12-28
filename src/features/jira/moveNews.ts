import type { TFunction } from "i18next";
import { toast } from "sonner";
import i18n from "@/i18n";
import { errorMessage } from "@/lib/errors";
import type { ErrorPayload } from "@/lib/tauri/commands";
import { openWebUrl } from "@/lib/tauri/links";

/** In the language of the user's account there. */
export const sentenceOfJira = (error: ErrorPayload | null): string | null =>
  typeof error?.details === "string" ? error.details : null;

/** Why a status was not changed. When Jira has refused it, in its own words. */
export function reasonNotMoved(
  error: ErrorPayload,
  t: TFunction,
): string | null {
  switch (error.code) {
    case "JIRA_REFUSED":
      return sentenceOfJira(error);
    case "JIRA_NETWORK":
      return t("jira.problem.network");
    case "JIRA_TIMEOUT":
      return t("jira.problem.timeout");
    case "JIRA_CONTEXT":
      return t("jira.status.problem.account");
    case "JIRA_AUTH":
      return t("jira.status.problem.login");
    case "JIRA_MISSING":
      return t("jira.status.problem.install");
    case "JIRA_STATUS":
      return t("jira.status.problem.name");
    case "JIRA_BUSY":
      return t("jira.status.problem.busy");
    default:
      return errorMessage(error);
  }
}

/*
 * What came of a change, for a user who can be anywhere by now.
 */

export function sayMoved(key: string, status: string): void {
  toast.success(i18n.t("jira.status.moved", { key, status }));
}

export function sayNotMoved(key: string, error: ErrorPayload): void {
  toast.error(i18n.t("jira.status.notMoved", { key }), {
    description: reasonNotMoved(error, i18n.t) ?? undefined,
  });
}

/** The `id` is that of the change. */
export function sayUnknown(
  id: string,
  key: string,
  url: string,
  error: ErrorPayload | null,
): void {
  const reason = sentenceOfJira(error);
  toast.warning(i18n.t("jira.status.unknownFor", { key }), {
    id,
    description: reason
      ? i18n.t("jira.status.said", { reason })
      : undefined,
    // Only they can find it out.
    duration: Infinity,
    action: { label: i18n.t("jira.detail.open"), onClick: () => openWebUrl(url) },
  });
}

/** It is known by now, or the user was told in another place. */
export function takeBackUnknown(id: string): void {
  toast.dismiss(id);
}
