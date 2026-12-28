import { useLayoutEffect, useRef, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils/cn";
import {
  hasNoText,
  readOnlyReason,
  tabOf,
  useEditorStore,
  type EditorTab,
  type Outside,
} from "./editorStore";
import { focusEditor, passOnFrom } from "./focusCode";

/** The version about which the user decides. */
function questionOf({ id, outside, difference, stamp }: EditorTab): string {
  const other = outside?.kind === "changed" ? outside.version : null;
  return [id, difference?.version ?? other ?? stamp].join(" ");
}

/** What the user can decide about a file that somebody else has changed. */
export function OutsideBar({ tab }: { tab: EditorTab }) {
  const { t } = useTranslation();
  const { id, outside, difference } = tab;
  /** What was asked when the pointer or the key went down. */
  const asked = useRef<string | null>(null);
  const { takeOther, keepMine, openDifference, closeDifference } =
    useEditorStore.getState();

  /** `isAnswer`: it decides, so it only counts for what the user has seen. */
  const choice = (
    label: string,
    choose: (id: string) => void,
    isAnswer = true,
  ) => (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className="h-6 px-2 text-[11px]"
      onPointerDown={() => {
        asked.current = questionOf(tab);
      }}
      onKeyDown={(event) => {
        if (!event.repeat) asked.current = questionOf(tab);
        // Each of them would click once more.
        else if (event.key === "Enter") event.preventDefault();
      }}
      onClick={() => {
        const before = asked.current;
        asked.current = null;
        const now = tabOf(id);
        // The button is the same for each version: a click must not get lost
        // while an agent writes often. So the bar stays, and asks once more.
        const isOther = !now || (before !== null && before !== questionOf(now));
        if (isAnswer && isOther) return;
        // Drawn at once: only what is there can get the keyboard.
        flushSync(() => choose(id));
        focusEditor();
      }}
    >
      {label}
    </Button>
  );

  if (difference) {
    return (
      <Bar key="difference">
        <p className="flex min-w-0 flex-1 flex-wrap gap-x-4 gap-y-1">
          <Colour className="bg-status-danger/25 ring-status-danger/60">
            {t("editor.difference.file")}
          </Colour>{" "}
          <Colour className="bg-status-success/25 ring-status-success/60">
            {t("editor.difference.own")}
          </Colour>
        </p>
        <div className="flex flex-wrap gap-1.5">
          {choice(t("editor.outside.take"), takeOther)}
          {choice(t("editor.difference.done"), closeDifference)}
        </div>
      </Bar>
    );
  }
  if (!outside) return null;
  const readOnly = outside.kind === "changed" ? outside.readOnly : null;
  return (
    <Bar key={`${outside.kind} ${readOnly}`}>
      <p className="min-w-0 flex-1 basis-44 text-pretty">
        {t(`editor.outside.${textFor(outside, readOnlyReason(tab) === null)}`)}
      </p>
      {outside.kind === "changed" ? (
        <div className="flex flex-wrap gap-1.5">
          {hasNoText(readOnly)
            ? null
            : choice(t("editor.outside.difference"), openDifference, false)}
          {choice(t("editor.outside.take"), takeOther)}
          {readOnly ? null : choice(t("editor.outside.keep"), keepMine)}
        </div>
      ) : null}
    </Bar>
  );
}

function textFor(outside: Outside, canSave: boolean) {
  if (outside.kind === "deleted") {
    return canSave ? "deletedWithText" : "deleted";
  }
  return outside.readOnly ?? "changed";
}

/** The keyboard does not get lost with it when it goes by itself. */
function Bar({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (ref.current) return passOnFrom(ref.current);
  }, []);
  return (
    <div
      ref={ref}
      role="status"
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-status-warning/30 bg-status-warning/10 px-3 py-1.5 text-[11px] leading-4"
    >
      {children}
    </div>
  );
}

function Colour({
  className,
  children,
}: {
  className: string;
  children: ReactNode;
}) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span
        aria-hidden
        className={cn("size-2.5 rounded-[3px] ring-1 ring-inset", className)}
      />
      {children}
    </span>
  );
}
