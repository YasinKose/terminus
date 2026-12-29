import type { TFunction } from "i18next";
import { errorMessage } from "@/lib/errors";
import type { ErrorPayload } from "@/lib/tauri/commands";

/** Why Jira could not be read; what `acli` said when only that is known. */
export function reasonOf(error: ErrorPayload, t: TFunction): string {
  if (error.code === "JIRA_NETWORK") return t("jira.problem.network");
  if (error.code === "JIRA_TIMEOUT") return t("jira.problem.timeout");
  return errorMessage(error);
}
