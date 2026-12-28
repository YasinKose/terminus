import type { TFunction } from "i18next";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CheckIcon } from "@/components/icons";
import { Spinner } from "@/components/Spinner";
import { Button } from "@/components/ui/button";
import { useSnippetStore } from "@/features/snippets/snippetStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import { errorMessage } from "@/lib/errors";
import { copyText } from "@/lib/tauri/clipboard";
import type { ErrorPayload } from "@/lib/tauri/commands";
import { openWebUrl } from "@/lib/tauri/links";
import { cn } from "@/lib/utils/cn";
import { dropHeldKey } from "@/lib/utils/dropHeldKey";
import { detectDesktopPlatform } from "@/platform/detection";
import { neededStep, useJiraStore } from "./jiraStore";

/** From the documentation of Atlassian. */
const INSTALL_COMMAND =
  "brew tap atlassian/homebrew-acli && brew install acli";
const LOGIN_COMMAND = "acli jira auth login --web";
const INSTALL_PAGE =
  "https://developer.atlassian.com/cloud/acli/guides/how-to-get-started/";

/** Why Jira could not be read; what `acli` said when only that is known. */
export function reasonOf(error: ErrorPayload, t: TFunction): string {
  if (error.code === "JIRA_NETWORK") return t("jira.problem.network");
  if (error.code === "JIRA_TIMEOUT") return t("jira.problem.timeout");
  return errorMessage(error);
}

/** Stands in the Jira view until there is something to show. */
export function Setup() {
  const { t } = useTranslation();
  const error = useJiraStore((s) => s.error);
  const step = neededStep(error);

  if (!step) return <Connecting error={error} />;
  return (
    <section
      aria-labelledby="jira-setup-title"
      className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto p-6"
    >
      <div className="my-auto w-full max-w-[35rem]">
        <h2
          id="jira-setup-title"
          className="text-xl font-semibold tracking-[-0.012em]"
        >
          {t("jira.setup.title")}
        </h2>
        <p className="mt-1.5 mb-5 text-sm leading-6 text-pretty text-muted-foreground">
          {t("jira.setup.description")}
        </p>
        <ol>
          <Step
            number={1}
            state={step === "install" ? "now" : "done"}
            title={t("jira.setup.install.title")}
          >
            {step === "install" ? <Install /> : null}
          </Step>
          <Step
            number={2}
            state={step === "login" ? "now" : "later"}
            title={t("jira.setup.login.title")}
          >
            <p>{t("jira.setup.login.description")}</p>
            {step === "login" ? (
              <Command
                command={LOGIN_COMMAND}
                label={t("jira.setup.login.run")}
              />
            ) : null}
          </Step>
        </ol>
      </div>
    </section>
  );
}

function Step({
  number,
  state,
  title,
  children,
}: {
  number: number;
  state: "done" | "now" | "later";
  title: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <li
      aria-current={state === "now" ? "step" : undefined}
      className={cn(
        "grid grid-cols-[1.5rem_minmax(0,1fr)] gap-3 border-t border-border/70 py-4 text-sm",
        state === "later" && "opacity-50",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "grid size-6 place-items-center rounded-full border border-border text-xs text-muted-foreground tabular-nums",
          state === "done" && "border-status-success text-status-success",
        )}
      >
        {state === "done" ? <CheckIcon className="size-3.5" /> : number}
      </span>
      <div className="min-w-0 space-y-2 leading-6 text-pretty text-muted-foreground">
        <h3 className="font-semibold text-foreground">
          {title}
          {state === "done" ? (
            <span className="sr-only">, {t("jira.setup.done")}</span>
          ) : null}
        </h3>
        {children}
      </div>
    </li>
  );
}

function Install() {
  const { t } = useTranslation();
  if (detectDesktopPlatform() === "macos") {
    return (
      <Command
        command={INSTALL_COMMAND}
        label={t("jira.setup.install.run")}
      />
    );
  }
  return (
    <>
      <p>{t("jira.setup.install.page")}</p>
      <Action>
        <InstallPageButton />
      </Action>
    </>
  );
}

function InstallPageButton({ className }: { className?: string }) {
  const { t } = useTranslation();
  return (
    <Button
      type="button"
      size="sm"
      className={className}
      onClick={() => openWebUrl(INSTALL_PAGE)}
    >
      {t("jira.setup.install.openPage")}
    </Button>
  );
}

const useIsChecking = () =>
  useJiraStore((s) => s.pending.check !== undefined);

/** A step can be done by now, which only the next check tells. */
function Action({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const isChecking = useIsChecking();
  return (
    <div className="flex flex-wrap items-center gap-3">
      {children}
      <span role="status" className="flex items-center gap-2">
        {isChecking ? (
          <>
            <Spinner />
            {t("jira.setup.connecting")}
          </>
        ) : null}
      </span>
    </div>
  );
}

/** What it shows is what it runs, or copies when no terminal can be opened. */
function Command({ command, label }: { command: string; label: string }) {
  const { t } = useTranslation();
  const hasWorkspace = useWorkspaceStore((s) => s.activeWorkspaceId !== null);
  return (
    <>
      <p>{t(hasWorkspace ? "jira.setup.runs" : "jira.setup.noWorkspace")}</p>
      <code
        translate="no"
        className="block rounded-lg border border-border bg-surface-sunken px-3 py-2 font-mono text-xs leading-5 break-words text-foreground select-text"
      >
        {command}
      </code>
      <Action>
        <CommandButton command={command} label={label} />
      </Action>
    </>
  );
}

function CommandButton({
  command,
  label,
  className,
}: {
  /** Stands beside the button for the user to see. */
  command: string;
  label: string;
  className?: string;
}) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const runInNewTerminal = useSnippetStore((s) => s.runInNewTerminal);
  const isChecking = useIsChecking();
  const [isStarting, setStarting] = useState(false);
  const [isCopied, setCopied] = useState(false);

  const run = async (workspace: string) => {
    // The new terminal gets the keyboard while Enter can still be held down.
    dropHeldKey({ key: "Enter", code: "" });
    setStarting(true);
    await runInNewTerminal(workspace, command);
    setStarting(false);
  };
  const copy = async () => setCopied(await copyText(command));

  return workspaceId ? (
    <Button
      type="button"
      size="sm"
      className={className}
      disabled={isStarting || isChecking}
      onClick={() => void run(workspaceId)}
    >
      {label}
    </Button>
  ) : (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className={className}
      onClick={() => void copy()}
    >
      <span aria-live="polite">
        {t(isCopied ? "jira.setup.copied" : "jira.setup.copy")}
      </span>
    </Button>
  );
}

/** The needed step in one line, for a view that still has something to show. */
export function Reconnect({
  step,
  className,
}: {
  step: "install" | "login";
  /** Of the button. */
  className?: string;
}) {
  const { t } = useTranslation();
  if (step === "install" && detectDesktopPlatform() !== "macos") {
    return <InstallPageButton className={className} />;
  }
  const command = step === "install" ? INSTALL_COMMAND : LOGIN_COMMAND;
  return (
    <>
      <code
        translate="no"
        className="min-w-0 font-mono text-[12px] break-words text-muted-foreground select-text"
      >
        {command}
      </code>
      <CommandButton
        command={command}
        label={t(`jira.setup.${step}.run`)}
        className={className}
      />
    </>
  );
}

/** Before the first answer, or when there was none. */
function Connecting({ error }: { error: ErrorPayload | null }) {
  const { t } = useTranslation();
  const isAsking = useJiraStore((s) => Object.keys(s.pending).length > 0);
  const refresh = useJiraStore((s) => s.refresh);
  const isWaiting = isAsking || !error;

  return (
    <section className="flex min-h-0 flex-1 flex-col items-center justify-center p-6 text-center">
      {isWaiting ? null : (
        <h2 className="text-sm font-semibold">{t("jira.setup.failed")}</h2>
      )}
      <p
        role="status"
        className="mt-1.5 flex max-w-sm items-center gap-2 text-sm leading-6 text-pretty break-words text-muted-foreground"
      >
        {isWaiting ? <Spinner /> : null}
        {isWaiting ? t("jira.setup.connecting") : reasonOf(error, t)}
      </p>
      {error ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="mt-4"
          disabled={isAsking}
          onClick={() => void refresh(true)}
        >
          {t("common.actions.retry")}
        </Button>
      ) : null}
    </section>
  );
}
