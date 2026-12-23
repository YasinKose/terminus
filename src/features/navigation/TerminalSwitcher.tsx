import { useEffect, useRef, type PointerEvent, type SyntheticEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  listTerminals,
  type KnownTerminal,
} from "@/features/sessions/everyTerminal";
import { StateMark } from "@/features/sessions/StateMark";
import { useRowState } from "@/features/sessions/useWorkState";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import { cn } from "@/lib/utils/cn";
import { useTerminalSwitcher } from "./useTerminalSwitcher";

const prevent = (event: SyntheticEvent) => event.preventDefault();

/** The terminals under Control + Tab, the one used last on top. */
export function TerminalSwitcher() {
  const { t } = useTranslation();
  const { switching, isListed, isHeld, select, finish, drop, giveUp } =
    useTerminalSwitcher();
  /** On a Mac, a click with Control held down ends without a click event. */
  const pressed = useRef<string | null>(null);
  // Terminals can be closed while the list stands.
  useWorkspaceStore((s) => s.workspaces);

  const terminals = switching && isListed ? listTerminals() : [];
  const rows = (switching?.ids ?? []).flatMap(
    (id) => terminals.find(({ sessionId }) => sessionId === id) ?? [],
  );
  const selected = rows.find(({ sessionId }) => sessionId === switching?.at);
  const state = useRowState(selected?.sessionId ?? "");

  return (
    <>
      {/* Only what changes in a region that is already there is read out. */}
      <p className="sr-only" role="status">
        {selected
          ? `${selected.title}, ${t(`sessions.states.${state}`)}, ${selected.place}, ${rows.indexOf(selected) + 1}/${rows.length}`
          : null}
      </p>
      {switching && (isListed || switching.isDropped) ? (
        <div
          data-terminal-switcher
          className="fixed inset-0 z-50"
          onContextMenu={prevent}
          // The keyboard stays where it is.
          onMouseDown={prevent}
          onPointerMove={(event) => {
            // The keys were let go where this window could not see it.
            if (!isHeld(event)) finish();
          }}
          onPointerDown={drop}
          onPointerUp={() => {
            if (switching.isDropped) giveUp();
          }}
        >
          {isListed ? (
            <div
              role="listbox"
              aria-label={t("switcher.title")}
              // Half a row more than nine, so that it shows when others follow.
              className="absolute top-[14vh] left-1/2 max-h-[min(19.5rem,70vh)] scroll-py-1 w-[min(27rem,calc(100vw-2rem))] -translate-x-1/2 overflow-y-auto overscroll-contain rounded-lg border border-border bg-popover p-1 text-xs shadow-dialog"
              onPointerDown={(event) => event.stopPropagation()}
            >
              {rows.map((terminal) => (
                <SwitcherRow
                  key={terminal.sessionId}
                  terminal={terminal}
                  selected={terminal === selected}
                  onPointerDown={() => {
                    pressed.current = terminal.sessionId;
                    select(terminal.sessionId);
                  }}
                  onPointerUp={() => {
                    if (pressed.current === terminal.sessionId) finish();
                    pressed.current = null;
                  }}
                />
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function SwitcherRow({
  terminal: { sessionId, title, place },
  selected,
  ...pointer
}: {
  terminal: KnownTerminal;
  selected: boolean;
  onPointerDown: (event: PointerEvent) => void;
  onPointerUp: (event: PointerEvent) => void;
}) {
  const { t } = useTranslation();
  const row = useRef<HTMLDivElement>(null);
  const state = useRowState(sessionId);

  useEffect(() => {
    if (selected) row.current?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);

  return (
    <div
      ref={row}
      role="option"
      aria-selected={selected}
      className={cn(
        "flex h-8 cursor-default items-center gap-2.5 rounded-md px-2.5",
        selected
          ? "bg-primary/20 text-foreground ring-1 ring-primary/70 ring-inset"
          : "text-foreground/85",
      )}
      {...pointer}
    >
      <StateMark state={state} />
      <span className="min-w-0 flex-1 truncate">{title}</span>
      <span className="sr-only">{t(`sessions.states.${state}`)}</span>
      <span
        className={cn(
          "max-w-[50%] shrink-0 truncate text-[11px]",
          selected ? "text-foreground/85" : "text-muted-foreground",
        )}
      >
        {place}
      </span>
    </div>
  );
}
