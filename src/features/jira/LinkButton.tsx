import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { LinkSimpleIcon } from "@/components/icons";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import { useTerminalCover, useUiStore } from "@/features/ui/uiStore";
import { dropMenuKey } from "@/lib/utils/dropHeldKey";
import { offeredKey } from "./issueKeys";
import { useFoundKeys } from "./useFoundKeys";

/*
 * Every terminal has this in its header, which is named `header` for its width.
 * So nothing of the Jira view belongs in here.
 */

/**
 * Offers to link the terminal to the issue that comes up in it. Nothing is there
 * without one, or when the terminal has an issue already.
 */
export function LinkButton({
  sessionId,
  title,
  isShown,
}: {
  sessionId: string;
  title: string;
  /** Its pane is on screen, as far as its workspace knows. */
  isShown: boolean;
}) {
  const { t } = useTranslation();
  const isCovered = useTerminalCover() !== null;
  const isLinked = useSessionMemory(
    (s) => s.entries[sessionId]?.jira !== undefined,
  );
  const isWanted = isShown && !isCovered && !isLinked;
  const found = useFoundKeys(sessionId, title, isWanted);
  const key = useMemo(() => offeredKey(found), [found]);
  if (!isWanted || !key) return null;
  const name = t("jira.link.offer", { key });
  return (
    <button
      type="button"
      aria-label={name}
      title={name}
      className="flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[12px]! whitespace-nowrap text-muted-foreground outline-none transition-colors duration-150 hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/35 focus-visible:ring-inset"
      // A click would take the keyboard from the terminal before the window is
      // there, which gives it back later.
      onMouseDown={(event) => event.preventDefault()}
      onKeyDown={dropMenuKey}
      onClick={(event) => {
        event.stopPropagation();
        useUiStore.getState().setLinking({ sessionId, key });
      }}
    >
      <LinkSimpleIcon aria-hidden className="size-3.5 shrink-0" />
      <span translate="no" className="tabular-nums sign-only:hidden">
        {key}?
      </span>
    </button>
  );
}
