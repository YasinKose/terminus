import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type Ref,
} from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  BinocularsIcon,
  EyeIcon,
  FolderSimpleIcon,
  ListChecksIcon,
  TreeStructureIcon,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useProjectStore } from "@/features/projects/projectStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { resolveSupportedLanguage } from "@/i18n";
import { reportError } from "@/lib/errors";
import { copyText } from "@/lib/tauri/clipboard";
import type { ProjectRecord } from "@/lib/tauri/contracts";
import type { JiraIssue } from "@/lib/tauri/jira";
import { cn } from "@/lib/utils/cn";
import { dropHeldKey } from "@/lib/utils/dropHeldKey";
import { isComposing } from "@/lib/utils/isComposing";
import { detectDesktopPlatform } from "@/platform/detection";
import { folderKey, projectOf } from "./folders";
import { useJiraStore } from "./jiraStore";
import {
  giveKeys,
  isForBox,
  isKeyboardFree,
  isShortcutForView,
} from "./places";
import {
  guarded,
  MAX_BYTES,
  MODES,
  NEW_DRAFT,
  prepare,
  type JiraDraft,
  type Prepared,
} from "./prompt";

const MODE_ICONS = {
  implement: ListChecksIcon,
  plan: TreeStructureIcon,
  investigate: BinocularsIcon,
} as const;

/**
 * Beside the button that starts. Here and below, a font needs its `!`: that of
 * every button and field comes from around it, by a rule in `index.css`.
 */
const QUIET =
  "h-7 gap-1.5 rounded-[7px] px-[9px] text-[12.5px]! text-muted-foreground hover:bg-accent hover:text-foreground";

const FIELD =
  "block w-full resize-none bg-transparent px-[13px] pt-[9px] pb-1 outline-none placeholder:text-(--jira-dim)";

/**
 * Where an issue is given to Claude. What the user writes here is kept with the
 * issue, and what `onStart` gets is what they can see before.
 */
export function ClaudeBox({
  issue,
  onStart,
  onReady,
}: {
  issue: JiraIssue;
  onStart?: (projectId: string, text: string) => Promise<void>;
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
  const [isStarting, setStarting] = useState(false);
  /** Also true before the button is drawn as such. */
  const isBusy = useRef(false);
  const projects = useProjectStore((s) => s.projects);
  const folder = useFolder(key, draft.projectId);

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
    flushSync(() => setOpen(open));
    focusField();
    if (!open || !field.current) return;
    // Its beginning is what the user has chosen here.
    field.current.setSelectionRange(0, 0);
    field.current.scrollTop = 0;
  };

  const chooseFolder = (projectId: string) => {
    change({ projectId });
    const site = useJiraStore.getState().context?.site;
    if (!site) return;
    useSettingsStore
      .getState()
      .setJiraFolder(site, projectOf(key), projectId)
      .catch((error) => reportError(t("errors.savePreference"), error));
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
      reportError(t("jira.give.failed"), error);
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
        <>
          <textarea
            ref={field}
            rows={11}
            // What is sent, but for line feeds at the end of an edited text:
            // the shell drops them, and here they are needed for the next line.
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
          <p
            id="jira-text-warning"
            className="px-[13px] pb-1 text-[12px] text-pretty text-status-warning"
          >
            {t("jira.give.warning")}
          </p>
        </>
      ) : isEdited ? null : (
        <textarea
          ref={field}
          rows={2}
          value={draft.note}
          aria-label={t("jira.give.note")}
          placeholder={t("jira.give.notePlaceholder")}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          className={cn(FIELD, "field-sizing-content max-h-32 min-h-[53px]")}
          onChange={({ currentTarget }) => change({ note: currentTarget.value })}
        />
      )}
      {isEdited ? (
        <p
          className={cn(
            "px-[13px] pb-1 text-[12px] text-pretty text-muted-foreground",
            !isOpen && "pt-[9px]",
          )}
        >
          {t("jira.give.edited")}{" "}
          <button
            type="button"
            className="cursor-pointer rounded-[3px] text-primary underline decoration-primary/40 underline-offset-[3px] outline-none hover:decoration-primary focus-visible:ring-2 focus-visible:ring-ring/60"
            onClick={() => {
              flushSync(() => change({ edited: null }));
              focusField();
            }}
          >
            {t("jira.give.reset")}
          </button>
        </p>
      ) : null}
      <State prepared={prepared} />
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
            onChoose={chooseFolder}
          />
        )}
        <span className="flex-1" />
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

/** Where Claude is to work, null until the user has chosen what is still there. */
function useFolder(
  issueKey: string,
  chosenId: string | null,
): ProjectRecord | null {
  const site = useJiraStore((s) => s.context?.site ?? "");
  const known = useSettingsStore(
    (s) => s.jiraFolders[folderKey(site, projectOf(issueKey))],
  );
  const projects = useProjectStore((s) => s.projects);
  const find = (wanted: string | null | undefined) =>
    projects.find(({ id }) => id === wanted);
  return find(chosenId) ?? find(known) ?? null;
}

function Modes({
  chosen,
  disabled,
  onChoose,
}: {
  chosen: JiraDraft["mode"];
  /** The text was edited by hand, so it does not change with them. */
  disabled: boolean;
  onChoose: (mode: JiraDraft["mode"]) => void;
}) {
  const { t } = useTranslation();
  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    const steps: Record<string, number> = {
      ArrowRight: 1,
      ArrowDown: 1,
      ArrowLeft: -1,
      ArrowUp: -1,
    };
    if (!Object.hasOwn(steps, event.key)) return;
    event.preventDefault();
    const next = MODES.indexOf(chosen) + steps[event.key] + MODES.length;
    const mode = MODES[next % MODES.length];
    onChoose(mode);
    event.currentTarget
      .querySelector<HTMLElement>(`[data-mode="${mode}"]`)
      ?.focus();
  };
  return (
    <div
      role="radiogroup"
      aria-label={t("jira.give.modes.label")}
      className="flex flex-wrap gap-0.5 px-1.5 pt-1.5"
      onKeyDown={onKeyDown}
    >
      {MODES.map((mode) => {
        const Icon = MODE_ICONS[mode];
        return (
          <button
            key={mode}
            type="button"
            role="radio"
            data-mode={mode}
            aria-checked={mode === chosen}
            disabled={disabled}
            tabIndex={mode === chosen ? 0 : -1}
            className="flex h-[27px] items-center gap-1.5 rounded-[6px] px-2.5 whitespace-nowrap text-muted-foreground outline-none transition-colors duration-150 not-disabled:hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 disabled:opacity-50 aria-checked:not-disabled:bg-accent aria-checked:not-disabled:text-foreground"
            onClick={() => onChoose(mode)}
          >
            <Icon className="size-3.5" aria-hidden />
            {t(`jira.give.modes.${mode}.name`)}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Why the text cannot be sent, and what is not in it. Also there without any of
 * that: a screen reader only reads what comes into it later.
 */
function State({ prepared }: { prepared: Prepared }) {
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
    <div role="status" className="px-[13px] text-[12px] text-pretty">
      {omitted > 0 ? (
        <p className="pb-1 text-muted-foreground">
          {t("jira.give.omitted", { count: omitted, limit })}
        </p>
      ) : null}
      {problem ? <p className="pb-1 text-status-danger">{problem}</p> : null}
    </div>
  );
}

function FolderChoice({
  ref,
  projects,
  chosen,
  onChoose,
}: {
  ref: Ref<HTMLButtonElement>;
  projects: ProjectRecord[];
  chosen: ProjectRecord | null;
  onChoose: (projectId: string) => void;
}) {
  const { t } = useTranslation();
  const isTwice = ({ displayName }: ProjectRecord) =>
    projects.filter((one) => one.displayName === displayName).length > 1;
  return (
    <Select
      value={chosen?.id ?? ""}
      disabled={projects.length === 0}
      onValueChange={(id) => {
        if (id) onChoose(id);
      }}
    >
      <SelectTrigger
        ref={ref}
        aria-label={t("jira.give.folder")}
        title={chosen?.canonicalPath}
        className={cn(
          QUIET,
          "min-w-0 border-transparent shadow-none data-[size=default]:h-7 dark:bg-transparent dark:hover:bg-accent [&>svg:last-child]:size-3",
          // Nothing starts before it is chosen.
          !chosen &&
            projects.length > 0 &&
            "border-primary/60 text-foreground data-[placeholder]:text-foreground",
        )}
      >
        <FolderSimpleIcon className="size-3.5" aria-hidden />
        <SelectValue
          placeholder={t(
            projects.length > 0 ? "jira.give.chooseFolder" : "jira.give.noFolder",
          )}
        >
          {chosen?.displayName}
        </SelectValue>
      </SelectTrigger>
      <SelectContent
        position="popper"
        side="top"
        align="start"
        className="max-h-64 max-w-80"
      >
        {projects.map((project) => (
          <SelectItem
            key={project.id}
            value={project.id}
            title={project.canonicalPath}
            className="text-[13px]"
          >
            {project.displayName}
            {isTwice(project) ? (
              <span className="ml-1.5 text-[12px] text-muted-foreground">
                {project.canonicalPath}
              </span>
            ) : null}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
