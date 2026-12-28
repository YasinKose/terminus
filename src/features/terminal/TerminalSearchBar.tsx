import { CaretDownIcon, CaretUpIcon, XIcon } from "@/components/icons";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { preventWebViewMenu } from "@/lib/utils/webViewMenu";
import type {
  TerminalRuntimeHandle,
  TerminalSearchDirection,
  TerminalSearchResults,
} from "./runtime";

export type TerminalSearchBarProps = {
  runtime: TerminalRuntimeHandle | undefined;
  /** Changes on every open request, so a repeated shortcut refocuses. */
  requestId: number;
  onClose: () => void;
};

const BUTTON_CLASS =
  "inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground";

export function TerminalSearchBar({
  runtime,
  requestId,
  onClose,
}: TerminalSearchBarProps) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const [term, setTerm] = useState("");
  const [results, setResults] = useState<TerminalSearchResults | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [requestId]);

  useEffect(() => {
    runtime?.setOnSearchResults(setResults);
    return () => {
      runtime?.setOnSearchResults(() => undefined);
      runtime?.clearSearch();
    };
  }, [runtime]);

  const search = (
    value: string,
    direction: TerminalSearchDirection,
    fromLatest = false,
  ) => {
    if (!value) {
      runtime?.clearSearch();
      setResults(null);
      return;
    }
    runtime?.search(value, direction, fromLatest);
  };

  const close = () => {
    onClose();
    runtime?.focus();
  };

  const count = !term || !results
    ? ""
    : results.count === 0
      ? t("terminal.search.none")
      : results.index < 0
        ? t("terminal.search.many", { total: results.count })
        : t("terminal.search.position", {
            current: results.index + 1,
            total: results.count,
          });

  return (
    <div
      role="search"
      className="absolute top-2 right-3 z-10 flex items-center gap-1 rounded-lg border border-border bg-surface-raised px-2 py-1 shadow-panel"
      // The menu of the terminal would paste into that, and not in here.
      onContextMenu={(event) => {
        event.stopPropagation();
        // The page does not see it any more.
        preventWebViewMenu(event.nativeEvent);
      }}
    >
      <input
        ref={inputRef}
        type="text"
        value={term}
        spellCheck={false}
        autoComplete="off"
        aria-label={t("terminal.search.label")}
        placeholder={t("terminal.search.label")}
        className="h-6 w-44 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
        onChange={(event) => {
          setTerm(event.target.value);
          search(event.target.value, "previous", true);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") {
            event.preventDefault();
            close();
          } else if (event.key === "Enter") {
            event.preventDefault();
            search(term, event.shiftKey ? "next" : "previous");
          }
        }}
      />
      <span
        aria-live="polite"
        className="min-w-12 text-right text-[11px] tabular-nums text-muted-foreground"
      >
        {count}
      </span>
      <button
        type="button"
        className={BUTTON_CLASS}
        aria-label={t("terminal.search.previous")}
        onClick={() => search(term, "previous")}
      >
        <CaretUpIcon aria-hidden className="size-3.5" />
      </button>
      <button
        type="button"
        className={BUTTON_CLASS}
        aria-label={t("terminal.search.next")}
        onClick={() => search(term, "next")}
      >
        <CaretDownIcon aria-hidden className="size-3.5" />
      </button>
      <button
        type="button"
        className={BUTTON_CLASS}
        aria-label={t("terminal.search.close")}
        onClick={close}
      >
        <XIcon aria-hidden className="size-3.5" />
      </button>
    </div>
  );
}
