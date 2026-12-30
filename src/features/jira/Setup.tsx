import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CheckIcon } from "@/components/icons";
import { Spinner } from "@/components/Spinner";
import { Button } from "@/components/ui/button";
import { useSnippetStore } from "@/features/snippets/snippetStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import { copyText } from "@/lib/tauri/clipboard";
import type { ErrorPayload } from "@/lib/tauri/commands";
import { openWebUrl } from "@/lib/tauri/links";
import { cn } from "@/lib/utils/cn";
import { dropHeldKey } from "@/lib/utils/dropHeldKey";
import { detectDesktopPlatform } from "@/platform/detection";
import { neededStep, useJiraStore } from "./jiraStore";
import { reasonOf } from "./reasonOf";

const GUIDES = "https://developer.atlassian.com/cloud/acli/guides";

type SetupCommands = {
  /** None where Atlassian's page has to say it. */
  install?: { command: string; about: "about" | "aboutWindows" };
  login: string;
  page: string;
};

/** What the user runs to get the tool of Atlassian, on this computer. */
function setupCommands(): SetupCommands {
  const login = "acli jira auth login --web";
  switch (detectDesktopPlatform()) {
    case "macos":
      return {
        // With the whole name, Homebrew also adds the list of Atlassian. From
        // version 7 on it must be told that this tool in it is trusted, and asks
        // for that itself.
        install: { command: "brew install atlassian/acli/acli", about: "about" },
        login,
        page: `${GUIDES}/how-to-get-started/`,
      };
    case "windows":
      return {
        // With ".exe" they are also found in a terminal that is inside WSL.
        install: {
          command:
            "winget.exe install --id Atlassian.AtlassianCLI --exact --source winget",
          about: "aboutWindows",
        },
        login: "acli.exe jira auth login --web",
        page: `${GUIDES}/install-windows/`,
      };
    default:
      return { login, page: `${GUIDES}/how-to-get-started/` };
  }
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
            {step === "login" ? <Login /> : null}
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
  const hasWorkspace = useHasWorkspace();
  const { install } = setupCommands();
  if (install) {
    return (
      <>
        <p>
          {t(`jira.setup.install.${install.about}`)}{" "}
          {t(hasWorkspace ? "jira.setup.install.runs" : "jira.setup.noWorkspace")}
        </p>
        <Shown command={install.command} />
        <Action>
          <InstallButtons command={install.command} />
        </Action>
      </>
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

function InstallButtons({
  command,
  className,
}: {
  command: string;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <>
      <RunButton
        command={command}
        label={t("jira.setup.install.run")}
        className={className}
      />
      <CopyButton command={command} className={className} />
      <InstallPageButton variant="outline" className={className} />
    </>
  );
}

function InstallPageButton({
  className,
  variant,
}: {
  className?: string;
  variant?: "outline";
}) {
  const { t } = useTranslation();
  return (
    <Button
      type="button"
      size="sm"
      variant={variant}
      className={className}
      onClick={() => openWebUrl(setupCommands().page)}
    >
      {t("jira.setup.install.openPage")}
    </Button>
  );
}

/** A new terminal can be opened in it. */
const useHasWorkspace = () =>
  useWorkspaceStore((s) => s.activeWorkspaceId !== null);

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
function Login() {
  const { t } = useTranslation();
  const hasWorkspace = useHasWorkspace();
  return (
    <>
      <p>{t(hasWorkspace ? "jira.setup.runs" : "jira.setup.noWorkspace")}</p>
      <Shown command={setupCommands().login} />
      <Action>
        <LoginButton />
      </Action>
    </>
  );
}

function Shown({ command }: { command: string }) {
  return (
    <code
      translate="no"
      className="block rounded-lg border border-border bg-surface-sunken px-3 py-2 font-mono text-xs leading-5 break-words text-foreground select-text"
    >
      {command}
    </code>
  );
}

function CopyButton({
  command,
  className,
}: {
  /** It stands beside the button for the user to see. */
  command: string;
  className?: string;
}) {
  const { t } = useTranslation();
  const [isCopied, setCopied] = useState(false);
  const copy = async () => setCopied(await copyText(command));
  return (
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

/** Runs what stands beside it. That is about the computer, not the project. */
function RunButton({
  command,
  label,
  className,
}: {
  command: string;
  label: string;
  className?: string;
}) {
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const runInNewTerminal = useSnippetStore((s) => s.runInNewTerminal);
  const isChecking = useIsChecking();
  const [isStarting, setStarting] = useState(false);
  if (!workspaceId) return null;

  const run = async () => {
    // The new terminal gets the keyboard while Enter can still be held down.
    dropHeldKey({ key: "Enter", code: "" });
    setStarting(true);
    await runInNewTerminal(workspaceId, command, { atHome: true });
    setStarting(false);
  };
  return (
    <Button
      type="button"
      size="sm"
      className={className}
      disabled={isStarting || isChecking}
      onClick={() => void run()}
    >
      {label}
    </Button>
  );
}

function LoginButton({ className }: { className?: string }) {
  const { t } = useTranslation();
  const { login } = setupCommands();
  return useHasWorkspace() ? (
    <RunButton
      command={login}
      label={t("jira.setup.login.run")}
      className={className}
    />
  ) : (
    <CopyButton command={login} className={className} />
  );
}

/** The needed step in short, for a view that still has something to show. */
export function Reconnect({
  step,
  className,
}: {
  step: "install" | "login";
  /** Of each button. */
  className?: string;
}) {
  const { install, login } = setupCommands();
  if (step === "install" && !install) {
    return <InstallPageButton className={className} />;
  }
  const toInstall = step === "install" ? install?.command : undefined;
  return (
    <>
      <code
        translate="no"
        className="min-w-0 font-mono text-[12px] break-words text-muted-foreground select-text"
      >
        {toInstall ?? login}
      </code>
      {toInstall ? (
        <InstallButtons command={toInstall} className={className} />
      ) : (
        <LoginButton className={className} />
      )}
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
