import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { Spinner } from "@/components/Spinner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { findTerminal } from "@/features/notifications/findTerminal";
import {
  terminalOf,
  useSessionMemory,
  type JiraLink,
} from "@/features/sessions/sessionMemory";
import { currentSessionTitle } from "@/features/sessions/sessionTitle";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { focusTerminal } from "@/features/terminal/focusTerminal";
import { useUiStore } from "@/features/ui/uiStore";
import type { WorkspaceView } from "@/lib/tauri/contracts";
import { cn } from "@/lib/utils/cn";
import { dropHeldKey, oneAnswerPerKey } from "@/lib/utils/dropHeldKey";
import { isComposing } from "@/lib/utils/isComposing";
import { canonicalKey, rankKeys, type RankedKey } from "./issueKeys";
import { hostOf } from "./hostOf";
import { neededStep } from "./jiraStore";
import { reasonOf } from "./reasonOf";
import { readFoundKeys } from "./useFoundKeys";
import { useTitles } from "./useTitles";

const MAX_OFFERED = 5;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-[0-9]+$/;

/** Links a terminal that is there already to an issue of Jira. */
export function LinkDialog({ workspaces }: { workspaces: WorkspaceView[] }) {
  const linking = useUiStore((s) => s.linking);
  if (!linking || !findTerminal(workspaces, linking.sessionId)) return null;
  return (
    <LinkQuestion
      key={linking.sessionId}
      sessionId={linking.sessionId}
      named={linking.key}
      workspaces={workspaces}
    />
  );
}

/** Jira is asked only while this is there, and nothing is changed in it. */
function LinkQuestion({
  sessionId,
  named,
  workspaces,
}: {
  sessionId: string;
  /** The issue that the button has offered. */
  named: string | undefined;
  workspaces: WorkspaceView[];
}) {
  const { t } = useTranslation();
  const entries = useSessionMemory((s) => s.entries);
  const now = entries[sessionId]?.jira;
  /** The Jira whose issues are looked for in terminals. */
  const site = useSettingsStore((s) => s.jiraProjects?.site);
  const [found, setFound] = useState<RankedKey[] | null>(null);
  const [picked, setPicked] = useState(named);
  const [typed, setTyped] = useState("");
  /** The issue of the field, once the user has asked for it. */
  const [other, setOther] = useState<string | null>(null);
  const [isNoKey, setIsNoKey] = useState(false);
  /** The issue that could not be linked, as something had changed. */
  const [refused, setRefused] = useState<string | null>(null);
  /**
   * The one to link as soon as its title is there, and the terminal that had it
   * when the user said so. Jira takes some seconds for the titles.
   */
  const [asked, setAsked] = useState<{
    key: string;
    previous: string | null;
  } | null>(null);

  useEffect(() => {
    let isCurrent = true;
    void readFoundKeys(sessionId).then((found) => {
      if (!isCurrent) return;
      const ranked = rankKeys(found);
      const isNamed = ({ key }: RankedKey) => key === named;
      // It can be gone from there since the button has offered it.
      const first = ranked.find(isNamed) ?? (named && { key: named, times: 1 });
      const others = ranked.filter((one) => !isNamed(one));
      setFound(first ? [first, ...others] : others);
    });
    return () => {
      isCurrent = false;
    };
  }, [named, sessionId]);

  // The terminal has that one already.
  const isLinked = (key: string) => now?.key === key && now.site === site;
  const ofSite = found
    ?.filter(({ key }) => !isLinked(key))
    .slice(0, MAX_OFFERED);
  const { context, titles, error, again } = useTitles((at) => [
    // The user waits for that of the field.
    ...(other ? [other] : []),
    ...(at === site ? (ofSite ?? []).map(({ key }) => key) : []),
  ]);
  const isElsewhere = context !== null && context.site !== site;
  const offered = isElsewhere && ofSite ? [] : ofSite;
  const canBe = (key: string) => titles[key] !== null;
  const choices = (offered ?? []).map(({ key }) => key).filter(canBe);
  const isTyping = typed.trim() !== "";
  const chosen = isTyping
    ? other
    : (choices.find((key) => key === picked) ?? choices[0] ?? null);
  // What comes up in the terminal is taken for one of the known Jira, until it is
  // known whose Jira this is.
  const from = context?.site ?? (isTyping ? undefined : site);
  const issue =
    from && chosen && canBe(chosen) ? { site: from, key: chosen } : null;
  const title = issue && titles[issue.key];
  const link = issue && title ? { ...issue, title } : null;
  // Said before it can be moved, so that nobody does so without having seen it.
  const owner = issue && terminalOf(entries, issue);
  const previous = owner === sessionId ? null : owner;
  const isAsked = asked !== null && asked.key === chosen && !error;
  const step = neededStep(error);

  const nameOf = (id: string) => {
    const leaf = findTerminal(workspaces, id)?.leaf;
    return leaf ? currentSessionTitle(leaf) : t("terminal.defaultTitle");
  };
  const close = () => useUiStore.getState().setLinking(null);
  const finish = (link: JiraLink, previous: string | null) => {
    const { linkIssue } = useSessionMemory.getState();
    if (linkIssue(sessionId, link, previous)) return close();
    setRefused(link.key);
    setAsked(null);
  };
  const confirm = () => {
    if (link) return finish(link, previous);
    // The user can have mistyped the number, so its title is shown first.
    if (!issue || isTyping) return;
    setPicked(issue.key);
    setAsked({ key: issue.key, previous });
    if (error) again();
  };
  // Each time, as every part of it can be the last one to come.
  useEffect(() => {
    if (!asked) return;
    if (error) setAsked(null);
    else if (isAsked && link) finish(link, asked.previous);
  });
  const readTyped = () => {
    const key = canonicalKey(typed.trim());
    const isKey = ISSUE_KEY.test(key);
    setIsNoKey(!isKey);
    if (!isKey) return;
    setOther(key);
    if (error) again();
  };

  const field = useRef<HTMLInputElement>(null);
  const choice = useRef<HTMLInputElement>(null);
  const isRead = offered !== undefined;
  useEffect(() => {
    if (!isRead) return;
    const at = document.activeElement;
    // The user is somewhere else in the window by now.
    const isTheirs = at?.matches("button, input:not([type=radio])");
    if (!isTheirs) (choice.current ?? field.current)?.focus();
  }, [chosen, isRead]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const isOnButton = (event.target as Element).closest("button") !== null;
    if (event.key !== "Enter" || isComposing(event.nativeEvent)) return;
    if (event.repeat || isOnButton) return;
    event.preventDefault();
    if (isTyping && (!other || error)) readTyped();
    else confirm();
  };

  const names = useId();
  const fieldId = useId();
  const underField = useId();
  const ownerId = useId();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        className="sm:max-w-md"
        {...oneAnswerPerKey}
        onKeyDown={onKeyDown}
        onEscapeKeyDown={(event) => {
          if (isComposing(event)) event.preventDefault();
          else dropHeldKey(event);
        }}
        onOpenAutoFocus={(event) => {
          // Until it is known what there is to choose from.
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (!useUiStore.getState().jira) focusTerminal(sessionId);
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("jira.link.title")}</DialogTitle>
          <DialogDescription>
            {t("jira.link.description", { name: nameOf(sessionId) })}
          </DialogDescription>
        </DialogHeader>

        {offered === undefined ? (
          <p role="status" className="flex h-9 items-center gap-2 text-sm">
            <Spinner />
            {t("jira.link.looking")}
          </p>
        ) : offered.length > 0 ? (
          <div
            role="radiogroup"
            aria-label={t("jira.link.offered")}
            className="space-y-0.5"
          >
            {offered.map(({ key, times }) => (
              <label
                key={key}
                className="flex h-9 min-w-0 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-sm transition-colors duration-150 hover:bg-accent/55 has-checked:bg-accent has-disabled:cursor-default has-disabled:text-muted-foreground has-disabled:hover:bg-transparent has-focus-visible:ring-2 has-focus-visible:ring-ring/35"
              >
                <input
                  ref={key === chosen ? choice : undefined}
                  type="radio"
                  name={names}
                  value={key}
                  checked={key === chosen}
                  disabled={!canBe(key)}
                  aria-describedby={
                    previous && key === chosen ? ownerId : undefined
                  }
                  className="size-3.5 shrink-0 accent-primary outline-none"
                  // In WebKit, a click gives it no keyboard, and arrows go on
                  // from the one that has it.
                  onClick={(event) => event.currentTarget.focus()}
                  onChange={() => {
                    setPicked(key);
                    setTyped("");
                    setOther(null);
                    setIsNoKey(false);
                    setRefused(null);
                    setAsked(null);
                  }}
                />
                <span translate="no" className="shrink-0 tabular-nums">
                  {key}
                </span>{" "}
                <span className="min-w-0 flex-1 truncate text-muted-foreground">
                  {!canBe(key)
                    ? t("jira.link.missing")
                    : (titles[key] ?? (error ? null : t("jira.link.reading")))}
                </span>{" "}
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {t("jira.link.times", { count: times })}
                </span>
              </label>
            ))}
          </div>
        ) : (
          <p className="text-sm text-pretty text-muted-foreground">
            {isElsewhere && site && ofSite?.length
              ? t("jira.link.elsewhere", { site: hostOf(site) })
              : t("jira.link.none")}
          </p>
        )}

        <div className="space-y-1.5">
          <Label htmlFor={fieldId}>{t("jira.link.other")}</Label>
          <Input
            ref={field}
            id={fieldId}
            value={typed}
            placeholder="ABC-123"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            aria-invalid={isNoKey || undefined}
            aria-describedby={underField}
            onChange={(event) => {
              setTyped(event.target.value);
              setOther(null);
              setIsNoKey(false);
              setRefused(null);
              setAsked(null);
            }}
          />
          <p
            id={underField}
            role="status"
            className={cn(
              "flex min-h-5 items-center gap-2 text-xs text-pretty text-muted-foreground",
              isNoKey && "text-destructive",
            )}
          >
            {isNoKey ? (
              t("jira.link.noKey")
            ) : !other ? (
              isTyping || offered?.length === 0 ? (
                t("jira.link.hint")
              ) : null
            ) : !canBe(other) ? (
              t("jira.link.missingOther", { key: other })
            ) : titles[other] ? (
              <span className="text-foreground">{titles[other]}</span>
            ) : error ? null : (
              <>
                <Spinner />
                {t("jira.link.reading")}
              </>
            )}
          </p>
        </div>

        {error ? (
          <Problem
            action={
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  if (!step) return again();
                  close();
                  useUiStore.getState().openJira();
                }}
              >
                {t(step ? "jira.link.openJira" : "common.actions.retry")}
              </Button>
            }
          >
            {step ? t(`jira.link.needs.${step}`) : reasonOf(error, t)}
          </Problem>
        ) : null}
        {refused !== null && refused === chosen ? (
          <Problem>{t("jira.link.refused")}</Problem>
        ) : null}
        {previous ? (
          <p id={ownerId} className="text-sm text-pretty">
            {t("jira.link.owner", { name: nameOf(previous) })}
          </p>
        ) : null}
        {issue && now && (now.key !== issue.key || now.site !== issue.site) ? (
          <p className="text-sm text-pretty">
            {t("jira.link.replaces", { key: now.key })}
          </p>
        ) : null}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={close}>
            {t("common.actions.cancel")}
          </Button>
          <Button
            type="button"
            disabled={isTyping ? !link : !issue}
            aria-busy={isAsked || undefined}
            onClick={confirm}
          >
            {isAsked ? <Spinner className="text-primary-foreground" /> : null}
            {t(previous ? "jira.link.move" : "jira.link.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Problem({
  action,
  children,
}: {
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-status-warning/30 bg-status-warning/10 px-3 py-2 text-sm"
    >
      <p className="min-w-0 flex-1 basis-56 text-pretty break-words">
        {children}
      </p>
      {action}
    </div>
  );
}
