import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { EyeIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { findTerminal } from "@/features/notifications/findTerminal";
import { goToTerminal } from "@/features/notifications/goToTerminal";
import { useProjectStore } from "@/features/projects/projectStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import { resolveSupportedLanguage } from "@/i18n";
import { reportError } from "@/lib/errors";
import { copyText } from "@/lib/tauri/clipboard";
import type { JiraIssue } from "@/lib/tauri/jira";
import { cn } from "@/lib/utils/cn";
import { dropHeldKey, dropMenuKey } from "@/lib/utils/dropHeldKey";
import { isComposing } from "@/lib/utils/isComposing";
import { detectDesktopPlatform } from "@/platform/detection";
import {
  FolderChoice,
  QUIET,
  useFolder,
  useRememberFolder,
} from "./FolderChoice";
import { useJiraStore, type JiraFailure } from "./jiraStore";
import { Modes } from "./Modes";
import {
  giveKeys,
  isForBox,
  isKeyboardFree,
  isShortcutForView,
} from "./places";
import {
  guarded,
  MAX_BYTES,
  NEW_DRAFT,
  prepare,
  type JiraDraft,
  type Prepared,
} from "./prompt";

/** Its font needs the `!` below, as in `QUIET`. */
const FIELD =
  "block w-full resize-none bg-transparent px-[13px] pt-[9px] pb-1 outline-none placeholder:text-(--jira-dim)";

/** In the middle of a text. */
export const LINK =
  "cursor-pointer rounded-[3px] text-primary underline decoration-primary/40 underline-offset-[3px] outline-none hover:decoration-primary focus-visible:ring-2 focus-visible:ring-ring/60";

/**
 * Where an issue is given to Claude. What the user writes here is kept with the
 * issue, and what `onStart` gets is what they can see before.
 */
export function ClaudeBox({
  issue,
  failure = null,
  onStart,
  onCancel,
  onReady,
}: {
  issue: JiraIssue;
  /** Why the last start failed. */
  failure?: JiraFailure | null;
  /** Fails with a reason for the user. Can take long, and outlive the box. */
  onStart?: (projectId: string, text: string) => Promise<void>;
  /** A terminal has the issue already, and keeps it if the user calls this. */
  onCancel?: () => void;
  /** Hears whether the key for it does something, also when the box goes. */
  onReady?: (isReady: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const { key } = issue;
  const language = resolveSupportedLanguage(i18n.resolvedLanguage);
  const draft = useJiraStore((s) => s.drafts[key]) ?? NEW_DRAFT;
  const prepared = useMemo(
    () => prepare(issue, draft, language),
    [issue, draft, language],
  );
  const isEdited = draft.edited !== null;
  const [isOpen, setOpen] = useState(isEdited);
  /** From when the text came before the user. It can be read again since. */
  const [seen, setSeen] = useState(issue);
  const hasChanged = useMemo(
    () =>
      isOpen &&
      !isEdited &&
      seen !== issue &&
      prepare(seen, draft, language).text !== prepared.text,
    [isOpen, isEdited, seen, issue, draft, language, prepared],
  );
  const [isStarting, setStarting] = useState(false);
  /** Also true before the button is drawn as such. */
  const isBusy = useRef(false);
  const projects = useProjectStore((s) => s.projects);
  const folder = useFolder(key, draft.projectId);
  const rememberFolder = useRememberFolder(key);

  const box = useRef<HTMLElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const folderChoice = useRef<HTMLButtonElement>(null);
  const focusField = () =>
    (field.current ?? toggle.current)?.focus({ preventScroll: true });

  const platform = detectDesktopPlatform();
  const isWindows = platform === "windows";
  const canStart = Boolean(onStart && folder && prepared.valid && !isStarting);

  const change = (more: Partial<JiraDraft>) => {
    const { drafts, setDraft } = useJiraStore.getState();
    setDraft(key, { ...(drafts[key] ?? NEW_DRAFT), ...more });
  };

  // Without it the caret would go to the end, as the text is not what was typed.
  const caret = useRef<number | null>(null);
  const edit = ({ currentTarget }: ChangeEvent<HTMLTextAreaElement>) => {
    const { value, selectionStart } = currentTarget;
    const edited = guarded(key, value);
    if (edited !== value) {
      caret.current = selectionStart + edited.length - value.length;
    }
    change({ edited });
  };
  useLayoutEffect(() => {
    if (caret.current === null) return;
    field.current?.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  });

  const showText = (open: boolean) => {
    flushSync(() => {
      setOpen(open);
      setSeen(issue);
    });
    focusField();
    if (!open || !field.current) return;
    // Its beginning is what the user has chosen here.
    field.current.setSelectionRange(0, 0);
    field.current.scrollTop = 0;
  };

  const copy = async () => {
    if (prepared.valid && (await copyText(prepared.text))) {
      toast.success(t("jira.give.copied"));
    }
  };
  const start = async () => {
    if (onStart && !folder) folderChoice.current?.focus();
    if (!canStart || !onStart || !folder || isBusy.current) return;
    // The new terminal gets the keyboard while Enter can still be held down.
    dropHeldKey({ key: "Enter", code: "" });
    isBusy.current = true;
    setStarting(true);
    try {
      await onStart(folder.id, prepared.text);
    } catch (error) {
      // Several can start at the same time, and this can come much later.
      reportError(t("jira.give.failedFor", { key }), error);
    } finally {
      isBusy.current = false;
      setStarting(false);
    }
  };
  const act = () => void (isWindows ? copy() : start());

  // Also from the issue and its row, which have no other use for it.
  const onShortcut = (event: KeyboardEvent) => {
    const { target, key: pressed, metaKey, ctrlKey, altKey, shiftKey } = event;
    const [mod, other] =
      platform === "macos" ? [metaKey, ctrlKey] : [ctrlKey, metaKey];
    if (pressed !== "Enter" || !mod || other || altKey || shiftKey) return;
    const view = box.current?.closest("[data-jira]");
    if (!view || !isShortcutForView(view, event)) return;
    if (!(target instanceof Element) || !isForBox(target, key)) return;
    event.preventDefault();
    if (!event.repeat) act();
  };
  const onShortcutRef = useRef(onShortcut);
  useLayoutEffect(() => {
    onShortcutRef.current = onShortcut;
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onShortcutRef.current(event);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);

  // Without a chosen folder, the key goes to that choice.
  const isReady =
    prepared.valid && (isWindows || (Boolean(onStart) && projects.length > 0));
  useLayoutEffect(() => {
    onReady?.(isReady);
    return () => onReady?.(false);
  }, [isReady, onReady]);

  const onKeyDown = (event: ReactKeyboardEvent) => {
    const { metaKey, ctrlKey, altKey, repeat, nativeEvent } = event;
    if (event.key !== "Escape" || !isOpen || isComposing(nativeEvent)) return;
    if (metaKey || ctrlKey || altKey || event.defaultPrevented) return;
    event.preventDefault();
    if (!repeat) showText(false);
  };

  const isWanted = useJiraStore((s) => s.giving === key);
  useLayoutEffect(() => {
    if (!isWanted) return;
    useJiraStore.setState({ giving: null });
    // Reading the issue takes a while, and the user can have gone on elsewhere.
    const now = document.activeElement;
    const isWaiting =
      isKeyboardFree() ||
      now?.closest("[data-jira-detail]") ||
      now?.closest<HTMLElement>("[data-issue]")?.dataset.issue === key;
    if (isWaiting) focusField();
  }, [isWanted, key]);

  return (
    <section
      ref={box}
      data-jira-box={isOpen ? "text" : "note"}
      aria-label={t("jira.give.give")}
      className="mx-3 mb-3 shrink-0 rounded-[10px] border border-border bg-surface-sunken transition-colors duration-150 focus-within:border-[color-mix(in_oklab,var(--primary)_60%,var(--border))]"
      onKeyDown={onKeyDown}
    >
      <Modes
        chosen={draft.mode}
        disabled={isEdited}
        onChoose={(mode) => change({ mode })}
      />
      {isOpen ? (
        <textarea
          key="text"
          ref={field}
          rows={11}
          // What is sent, but for line feeds at the end of an edited text: the
          // shell drops them, and here they are needed for the next line.
          value={draft.edited ?? prepared.text}
          aria-label={t("jira.give.text")}
          aria-describedby="jira-text-warning"
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          className={cn(
            FIELD,
            "max-h-[min(230px,35vh)] font-mono! text-[12.5px]! leading-[1.55]!",
          )}
          onChange={edit}
        />
      ) : isEdited ? null : (
        <textarea
          key="note"
          ref={field}
          rows={2}
          value={draft.note}
          aria-label={t("jira.give.note")}
          aria-describedby="jira-text-warning"
          placeholder={t("jira.give.notePlaceholder")}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          className={cn(FIELD, "field-sizing-content max-h-32 min-h-[53px]")}
          onChange={({ currentTarget }) => change({ note: currentTarget.value })}
        />
      )}
      {/* Also for who sends it without having read it. */}
      <p
        id="jira-text-warning"
        className={cn(
          "px-[13px] pb-1 text-[12px] text-pretty text-status-warning",
          !isOpen && isEdited && "pt-[9px]",
        )}
      >
        {t("jira.give.warning")}
      </p>
      {isEdited ? (
        <p className="px-[13px] pb-1 text-[12px] text-pretty text-muted-foreground">
          {t("jira.give.edited")}{" "}
          <button
            type="button"
            className={LINK}
            onClick={() => {
              flushSync(() => {
                change({ edited: null });
                setSeen(issue);
              });
              focusField();
            }}
          >
            {t("jira.give.reset")}
          </button>
        </p>
      ) : null}
      <State
        prepared={prepared}
        hasChanged={hasChanged}
        failure={failure}
        isAgain={Boolean(onCancel)}
      />
      <div className="flex items-center gap-1.5 py-1.5 pr-1.5 pl-2">
        <Button
          ref={toggle}
          type="button"
          variant="ghost"
          className={cn(QUIET, "has-[>svg]:px-[9px]")}
          aria-expanded={isOpen}
          onClick={() => showText(!isOpen)}
        >
          <EyeIcon className="size-3.5" aria-hidden />
          {t(isOpen ? "jira.give.hideText" : "jira.give.showText")}
        </Button>
        {isWindows ? null : (
          <FolderChoice
            ref={folderChoice}
            projects={projects}
            chosen={folder}
            onChoose={(projectId) => {
              change({ projectId });
              rememberFolder(projectId);
            }}
          />
        )}
        <span className="flex-1" />
        {onCancel ? (
          <Button
            type="button"
            variant="ghost"
            className={QUIET}
            onClick={onCancel}
          >
            {t("common.actions.cancel")}
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          className="h-[29px] gap-[9px] rounded-[7px] pr-2.5 pl-[13px] font-semibold!"
          disabled={isWindows ? !prepared.valid : !canStart}
          aria-keyshortcuts={platform === "macos" ? "Meta+Enter" : "Control+Enter"}
          onClick={act}
        >
          {t(isWindows ? "jira.give.copy" : "jira.give.start")}
          <kbd
            aria-hidden
            className="font-sans text-[11.5px] font-medium opacity-70"
          >
            {giveKeys()}
          </kbd>
        </Button>
      </div>
    </section>
  );
}

/**
 * Why the text cannot be sent or was not, and what is not in it. The part that
 * changes while the box is there is there without any of it too: a screen reader
 * only reads what comes into it later. Why a start failed is read out from
 * outside, as this box was not there while Claude was starting.
 */
function State({
  prepared,
  hasChanged,
  failure,
  isAgain,
}: {
  prepared: Prepared;
  /** It is another one than the user has begun to read. */
  hasChanged: boolean;
  failure: JiraFailure | null;
  isAgain: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { text, bytes, omitted, valid } = prepared;
  const limit = MAX_BYTES / 1024;
  const size = (Math.ceil((bytes / 1024) * 10) / 10).toLocaleString(
    i18n.resolvedLanguage,
  );
  const problem = valid
    ? null
    : bytes > MAX_BYTES
      ? t("jira.give.tooLong", { size, limit })
      : t(text.trim() ? "jira.give.badCharacter" : "jira.give.empty");
  return (
    <div className="px-[13px] text-[12px] text-pretty">
      <div role="status">
        {hasChanged ? (
          <p className="pb-1 text-status-warning">{t("jira.give.changed")}</p>
        ) : null}
        {omitted > 0 ? (
          <p className="pb-1 text-muted-foreground">
            {t("jira.give.omitted", { count: omitted, limit })}
          </p>
        ) : null}
        {problem ? <p className="pb-1 text-status-danger">{problem}</p> : null}
      </div>
      {failure ? <Failed {...failure} /> : null}
      {isAgain ? (
        <p className="pb-1 text-muted-foreground">{t("jira.give.again")}</p>
      ) : null}
    </div>
  );
}

/** The terminal of a start that failed stays open, as it can show more. */
function Failed({ reason, terminal }: JiraFailure) {
  const { t } = useTranslation();
  const isThere = useWorkspaceStore(
    (s) => terminal !== null && findTerminal(s.workspaces, terminal) !== null,
  );
  return (
    <p className="pb-1 text-status-danger">
      {t("jira.give.failed")}. {reason}{" "}
      {terminal && isThere ? (
        <button
          type="button"
          className={LINK}
          onKeyDown={dropMenuKey}
          onClick={() => goToTerminal(terminal)}
        >
          {t("jira.work.go")}
        </button>
      ) : null}
    </p>
  );
}
