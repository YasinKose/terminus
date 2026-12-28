import type { KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  BinocularsIcon,
  ListChecksIcon,
  TreeStructureIcon,
} from "@/components/icons";
import { MODES, type JiraDraft } from "./prompt";

const MODE_ICONS = {
  implement: ListChecksIcon,
  plan: TreeStructureIcon,
  investigate: BinocularsIcon,
} as const;

/** What Claude is asked to do with an issue. */
export function Modes({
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
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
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
