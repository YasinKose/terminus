import { lazy, Suspense, useEffect, useLayoutEffect, useRef } from "react";
import { passKeyboardTo, useOverlays } from "@/components/ui/overlay-mark";
import { focusEditor } from "@/features/editor/focusCode";
import { shownTerminal } from "@/features/notifications/goToTerminal";
import { focusTerminal } from "@/features/terminal/focusTerminal";
import { takeBeforeJira } from "@/features/ui/beforeJira";
import {
  leaveJira,
  terminalCover,
  useTerminalCover,
  useUiStore,
} from "@/features/ui/uiStore";
import { cn } from "@/lib/utils/cn";
import { dropHeldKey } from "@/lib/utils/dropHeldKey";
import { JiraBoundary } from "./JiraBoundary";

let JiraView = lazy(() =>
  import("./JiraView").then((module) => ({ default: module.JiraView })),
);

/**
 * Loaded anew, as that can be what failed, and without the issue that was open:
 * what somebody wrote in it is what can most likely not be drawn.
 */
function tryAgain(): void {
  JiraView = lazy(async () => {
    const { useJiraStore } = await import("./jiraStore");
    await useJiraStore.getState().select(null);
    const module = await import("./JiraView");
    return { default: module.JiraView };
  });
  useUiStore.getState().openJira();
}

/**
 * Jira over the terminals, the editor, and the panels, which all go on behind
 * it. A terminal that is looked at takes its place for now.
 */
export function JiraArea() {
  const jira = useUiStore((s) => s.jira);
  const closeJira = useUiStore((s) => s.closeJira);
  const isBehind = useTerminalCover() !== "jira";
  const areaRef = useRef<HTMLDivElement>(null);
  const isOpen = jira !== null;

  useLayoutEffect(() => {
    if (!isOpen) {
      goBack();
      return;
    }
    const area = areaRef.current;
    // At once: until the view is loaded, the keys would go on in the terminal.
    // Once it is, it has taken the keyboard before this runs.
    if (area && !area.contains(document.activeElement)) area.focus();
    return () => {
      // The button that closed it can still be held down.
      for (const key of ["Enter", " "]) dropHeldKey({ key, code: "" });
    };
  }, [isOpen]);
  // The window shows something else, without projects for example.
  useEffect(() => leaveJira, []);

  if (!jira) return null;
  return (
    <div
      ref={areaRef}
      data-jira-area
      tabIndex={-1}
      className={cn(
        "absolute inset-0 z-40 flex bg-background outline-none",
        isBehind && "invisible pointer-events-none",
      )}
      aria-hidden={isBehind || undefined}
      inert={isBehind || undefined}
    >
      <JiraBoundary request={jira} onRetry={tryAgain} onClose={closeJira}>
        <Suspense fallback={null}>
          <JiraView target={jira.target} onClose={closeJira} />
        </Suspense>
      </JiraBoundary>
    </div>
  );
}

/** Gives the keyboard to what had it before, or to what is in front now. */
function goBack(): void {
  const before = takeBeforeJira();
  if (before === undefined) return;
  const place = before && canGoBackTo(before) ? before : null;
  if (useOverlays.getState().open > 0) {
    // It gets the keyboard when they have closed.
    passKeyboardTo(place);
    return;
  }
  if (place instanceof HTMLElement) {
    place.focus();
    if (document.activeElement === place) return;
  }
  const paneId = shownTerminal();
  if (terminalCover() === "editor") focusEditor();
  else if (paneId) focusTerminal(paneId);
}

/** Not to a button of the window, nor to what is behind something by now. */
function canGoBackTo(place: Element): boolean {
  if (!place.isConnected || place.closest("[inert]")) return false;
  if (!place.closest("#workspace-main")) return false;
  const terminal = place.closest<HTMLElement>("[data-terminus-host]");
  return !terminal || terminal.dataset.terminusHost === shownTerminal();
}
