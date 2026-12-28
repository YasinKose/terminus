import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { useOverlays } from "@/components/ui/overlay-mark";
import type { JiraRow, JiraTarget } from "@/lib/tauri/jira";
import { cn } from "@/lib/utils/cn";
import { dropHeldKey } from "@/lib/utils/dropHeldKey";
import { isComposing } from "@/lib/utils/isComposing";
import { whoLostKeyboard } from "@/lib/utils/keyboardPlace";
import { EmptyList } from "./EmptyList";
import { Footer, type Place } from "./Footer";
import { groupIssues } from "./groupIssues";
import { IssueBoard } from "./IssueBoard";
import { IssuePane } from "./IssueDetail";
import { IssueList } from "./IssueList";
import { useJiraStore } from "./jiraStore";
import { Notices } from "./Notices";
import {
  firstIssue,
  focusIssue,
  isInField,
  isIssue,
  issueElement,
} from "./places";
import { Setup } from "./Setup";
import { tabId, Toolbar } from "./Toolbar";

/** Up to this width there is no room for an issue beside the others. */
const MAX_NARROW = 860;

const NO_ROWS: JiraRow[] = [];

/**
 * The user's issues, in place of the terminals. While it is there, it looks
 * again whenever the window comes back; when it goes, Jira is asked nothing.
 */
export function JiraView({
  target,
  onClose,
}: {
  /** To be opened. A new object opens it again, also when it is the same one. */
  target?: JiraTarget;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const panelId = useId();
  const viewRef = useRef<HTMLElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const tab = useJiraStore((s) => s.tab);
  const board = useJiraStore((s) => s.board);
  const query = useJiraStore((s) => s.query);
  const selected = useJiraStore((s) => s.selected);
  const page = useJiraStore((s) => s.pages[s.tab]?.value ?? null);
  const hasRead = useJiraStore(
    (s) =>
      Object.keys(s.pages).length > 0 ||
      (s.selected !== null && s.detail !== null),
  );
  const isReading = useJiraStore(
    (s) => s.pending.list !== undefined || s.pending.check !== undefined,
  );
  const rows = page?.rows ?? NO_ROWS;
  const groups = useMemo(() => groupIssues(rows, query), [rows, query]);
  const covers = useIsNarrow(viewRef) && selected !== null;
  const [place, setPlace] = useState<Place>("issues");

  useEffect(() => {
    void useJiraStore.getState().open(target);
  }, [target]);
  useEffect(() => {
    const look = () => void useJiraStore.getState().refresh(false);
    window.addEventListener("focus", look);
    return () => {
      window.removeEventListener("focus", look);
      useJiraStore.getState().close();
    };
  }, []);

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (view && !view.contains(document.activeElement)) focusIssue(view, null);
  }, []);
  // An issue comes back with a new element in another group, or not at all.
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (view && isIssue(whoLostKeyboard())) {
      focusIssue(view, issueElement(view));
    }
  }, [groups, board]);

  const closeIssue = () => {
    const closed = selected;
    // Drawn at once: what is covered can get no keyboard.
    flushSync(() => void useJiraStore.getState().select(null));
    const view = viewRef.current;
    if (!view || isIssue(document.activeElement)) return;
    focusIssue(view, issueElement(view, closed));
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const view = viewRef.current;
    const { target: at, key } = event;
    const { open, isNavigating } = useOverlays.getState();
    if (!view || !(at instanceof Element)) return;
    // While a terminal is looked at in its place.
    if (view.closest("[inert]")) return;
    if (event.defaultPrevented || isComposing(event)) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    // Behind a dialog or a menu, or while the user goes through the terminals.
    if (open > 0 || isNavigating) return;
    // Something around the view has the keyboard when nothing in it does.
    const isNobody = at.contains(view);
    if (!isNobody && !view.contains(at)) return;
    const isSearch = at === searchRef.current;
    if (isInField(at) && !isSearch) return;
    const isInIssue = at.closest("[data-jira-detail]") !== null;

    const act = (): boolean => {
      if (key === "Escape") {
        // Held down, it would leave one after the other.
        if (event.repeat) return true;
        if (isSearch) {
          flushSync(() => useJiraStore.getState().setQuery(""));
          focusIssue(view, issueElement(view));
        } else if (selected !== null && hasRead) {
          closeIssue();
        } else {
          dropHeldKey(event);
          onClose();
        }
        return true;
      }
      if (covers) return false;
      if (key === "/" && !isSearch && searchRef.current) {
        searchRef.current.focus();
        searchRef.current.select();
        return true;
      }
      if (key === "Enter" && (isSearch || isNobody)) {
        const issue = isSearch ? firstIssue(view) : issueElement(view);
        if (!event.repeat) issue?.click();
        return issue !== null;
      }
      const isToIssues =
        key === "ArrowDown" || (key === "ArrowUp" && !isSearch);
      if (isToIssues && !isInIssue) {
        const issue = isSearch ? firstIssue(view) : issueElement(view);
        if (issue) focusIssue(view, issue);
        return issue !== null;
      }
      return false;
    };
    if (act()) event.preventDefault();
  };
  // Not at the element of the view: nobody can have the keyboard.
  const onKeyDownRef = useRef(onKeyDown);
  useLayoutEffect(() => {
    onKeyDownRef.current = onKeyDown;
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onKeyDownRef.current(event);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);

  const onFocus = ({ target: at }: FocusEvent<HTMLElement>) => {
    if (at === searchRef.current) setPlace("search");
    else if (at.closest("[data-jira-detail]")) setPlace("beside");
    else setPlace(isIssue(at) || at === viewRef.current ? "issues" : "button");
  };

  return (
    <section
      ref={viewRef}
      data-jira
      tabIndex={-1}
      aria-label={t("jira.view.label")}
      className={cn(
        "flex h-full min-h-0 w-full min-w-0 flex-1 flex-col bg-background text-[13px] leading-[1.45] text-foreground outline-none",
        // For what matters less. On a light page it could not be read paler.
        "[--jira-dim:var(--muted-foreground)] dark:[--jira-dim:color-mix(in_oklab,var(--muted-foreground)_80%,transparent)]",
      )}
      onFocus={onFocus}
    >
      {hasRead ? (
        <>
          <div className="relative flex min-h-0 flex-1 flex-col">
            <div className="shrink-0" inert={covers || undefined}>
              <Toolbar searchRef={searchRef} panelId={panelId} />
              <Notices />
            </div>
            <div className="flex min-h-0 flex-1">
              <div
                role="tabpanel"
                id={panelId}
                aria-labelledby={tabId(tab)}
                aria-busy={isReading || undefined}
                inert={covers || undefined}
                className="flex min-h-0 min-w-0 flex-1"
              >
                {groups.length === 0 ? (
                  <EmptyList page={page} isReading={isReading} />
                ) : board ? (
                  <IssueBoard key={tab} groups={groups} />
                ) : (
                  <IssueList key={tab} groups={groups} />
                )}
              </div>
              {selected === null ? null : (
                <IssuePane
                  issueKey={selected}
                  row={rows.find(({ key }) => key === selected) ?? null}
                  covers={covers}
                  onClose={closeIssue}
                />
              )}
            </div>
          </div>
          <Footer
            place={covers ? "over" : place}
            hasIssues={groups.length > 0}
          />
        </>
      ) : (
        <Setup />
      )}
    </section>
  );
}

function useIsNarrow(view: RefObject<HTMLElement | null>): boolean {
  const [isNarrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const element = view.current;
    if (!element) return;
    const measure = () => {
      // Nothing has a size while the window is hidden.
      const width = element.clientWidth;
      if (width > 0) setNarrow(width <= MAX_NARROW);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [view]);
  return isNarrow;
}
