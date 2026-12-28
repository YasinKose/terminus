import type { TFunction } from "i18next";
import { toast } from "sonner";
import i18n from "@/i18n";
import { errorMessage } from "@/lib/errors";
import type { ErrorPayload } from "@/lib/tauri/commands";
import type { JiraRefusal, JiraStatus } from "@/lib/tauri/jira";
import { openWebUrl } from "@/lib/tauri/links";

const refusalIn = (error: ErrorPayload | null): Partial<JiraRefusal> =>
  typeof error?.details === "object" ? (error.details ?? {}) : {};

/** In the language of the user's account there. */
export const sentenceOfJira = (error: ErrorPayload | null): string | null =>
  refusalIn(error).sentence ?? null;

/** The one that the issue had right after Jira has refused another one. */
export const statusInJira = (error: ErrorPayload | null): JiraStatus | null =>
  refusalIn(error).status ?? null;

/** Why a status was not changed. When Jira has refused it, in its own words. */
export function reasonNotMoved(
  error: ErrorPayload,
  t: TFunction,
): string | null {
  switch (error.code) {
    case "JIRA_REFUSED":
      return sentenceOfJira(error);
    // There is nothing more to say.
    case "JIRA_NO_STATUSES":
      return null;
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

export function sayNotMoved(
  key: string,
  error: ErrorPayload,
  /** The status that it has, if the user has seen another one here. */
  found: string | null = null,
): void {
  const lines = [
    reasonNotMoved(error, i18n.t),
    found && i18n.t("jira.status.found", { status: found }),
  ];
  toast.error(i18n.t("jira.status.notMoved", { key }), {
    description: lines.filter(Boolean).join("\n") || undefined,
    descriptionClassName: "whitespace-pre-line",
  });
}

/**
 * The question of a card has gone, and not by the user. Nothing was sent, so
 * nothing has failed. The reason is the status that the issue has by now, or why
 * its card is not there.
 */
export function sayQuestionGone(
  key: string,
  why: { status: string } | "unlisted" | "unmatched",
): void {
  toast.info(i18n.t("jira.status.notMoved", { key }), {
    description:
      typeof why === "object"
        ? i18n.t("jira.status.found", why)
        : i18n.t(`jira.status.${why}`),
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
