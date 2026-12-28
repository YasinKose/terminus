import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import type { JiraRow, JiraTarget } from "@/lib/tauri/jira";
import { cn } from "@/lib/utils/cn";
import { dropHeldKey } from "@/lib/utils/dropHeldKey";
import { whoLostKeyboard } from "@/lib/utils/keyboardPlace";
import { EmptyList } from "./EmptyList";
import { Footer, type Place } from "./Footer";
import { groupIssues } from "./groupIssues";
import { IssueBoard } from "./IssueBoard";
import { IssuePane } from "./IssueDetail";
import { IssueList } from "./IssueList";
import { canCarry, isAskedSent, useJiraStore } from "./jiraStore";
import { Notices } from "./Notices";
import {
  firstIssue,
  focusIssue,
  isForBox,
  isForView,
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
  const [isAtBox, setAtBox] = useState(true);
  const [isBoxReady, setBoxReady] = useState(false);
  const [isCarrying, setCarrying] = useState(false);
  const canDrag = useJiraStore(
    (s) =>
      s.board &&
      groups.some((group) => group.rows.some(({ key }) => canCarry(s, key))),
  );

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
  // An issue comes back with a new element in another group, or not at all. The
  // question of a card goes with it.
  useLayoutEffect(() => {
    const view = viewRef.current;
    const lost = whoLostKeyboard();
    const isOfIssue =
      isIssue(lost) || Boolean(lost?.closest("[data-jira-question]"));
    if (view && isOfIssue) {
      focusIssue(view, issueElement(view));
    }
  }, [groups, board]);

  // A question that cannot be seen would still get the next Escape.
  useLayoutEffect(() => {
    if (covers) useJiraStore.getState().putBack();
  }, [covers]);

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
    if (!view || !(at instanceof Element) || !isForView(view, event)) return;
    const isNobody = at.contains(view);
    const isSearch = at === searchRef.current;
    // Escape does nothing in a text, so it goes on from there as well.
    if (isInField(at) && !isSearch && key !== "Escape") return;
    const isInIssue = at.closest("[data-jira-detail]") !== null;

    const act = (): boolean => {
      if (key === "Escape") {
        // Held down, it would leave one after the other.
        if (event.repeat) return true;
        const state = useJiraStore.getState();
        if (state.asked && !isAskedSent(state)) {
          state.putBack();
        } else if (at.closest("[data-jira-question]")) {
          // It is on its way to Jira, and nothing takes that back.
        } else if (isSearch) {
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

  const noticePlace = (at: Element) => {
    // A click has chosen another issue by now.
    setAtBox(isForBox(at, useJiraStore.getState().selected));
    const box = at.closest<HTMLElement>("[data-jira-box]")?.dataset.jiraBox;
    if (at === searchRef.current) setPlace("search");
    else if (at.closest("[data-jira-status]")) setPlace("status");
    else if (at.closest("[data-jira-question]")) setPlace("question");
    else if (box === "text") setPlace("text");
    else if (box && isInField(at)) setPlace("note");
    else if (at.closest("[data-jira-detail]")) setPlace("beside");
    else setPlace(isIssue(at) || at === viewRef.current ? "issues" : "button");
  };
  // Something else than the user in here can have chosen another issue, such as
  // the button of a terminal. Then the keys do something else where they are.
  useLayoutEffect(() => {
    const at = document.activeElement;
    if (at && viewRef.current?.contains(at)) noticePlace(at);
  }, [selected]);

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
      onFocus={({ target }) => noticePlace(target)}
      // A button that keeps the keyboard can have changed what the keys do.
      onClick={({ currentTarget }) => {
        const at = document.activeElement;
        if (at && currentTarget.contains(at)) noticePlace(at);
      }}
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
                  <IssueBoard key={tab} rows={rows} onCarry={setCarrying} />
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
                  onBoxReady={setBoxReady}
                />
              )}
            </div>
          </div>
          <Footer
            place={place}
            covers={covers}
            givesFromHere={isAtBox && isBoxReady}
            hasIssues={groups.length > 0}
            canDrag={canDrag}
            isCarrying={isCarrying}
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
