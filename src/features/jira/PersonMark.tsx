import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils/cn";
import { useJiraStore } from "./jiraStore";

/** Hues of the palette, all as light as each other for the dark letters. */
const COLORS = [
  "bg-[oklch(from_var(--terminal-green)_0.78_0.08_h)]",
  "bg-[oklch(from_var(--terminal-blue)_0.78_0.08_h)]",
  "bg-[oklch(from_var(--terminal-magenta)_0.78_0.08_h)]",
  "bg-[oklch(from_var(--terminal-red)_0.78_0.08_h)]",
  "bg-[oklch(from_var(--terminal-cyan)_0.78_0.08_h)]",
];
const OWN_COLOR = "bg-[oklch(from_var(--primary)_0.79_0.12_h)]";

/** What the user is called in Jira, as far as their issues tell. */
const useOwnName = () =>
  useJiraStore(({ pages: { assigned, sprint } }) => {
    const own = [assigned, sprint].flatMap((page) => page?.value.rows ?? []);
    return own.find(({ mine }) => mine)?.assignee ?? null;
  });

/** The same person always has the same one. */
function colorOf(name: string): string {
  let sum = 0;
  for (const letter of name) {
    sum = (sum * 31 + (letter.codePointAt(0) ?? 0)) % 9973;
  }
  return COLORS[sum % COLORS.length];
}

/** The first letters of someone's name. */
export function PersonMark({
  name,
  isNamedBeside = false,
  className,
}: {
  name: string;
  /** The words beside it say who it is. */
  isNamedBeside?: boolean;
  className?: string;
}) {
  const { i18n } = useTranslation();
  const isOwn = useOwnName() === name;
  const words = name.split(/\s+/).filter(Boolean);
  const letters = [words[0], words.length > 1 ? words.at(-1) : undefined]
    .map((word) => [...(word ?? "")][0] ?? "")
    .join("");
  return (
    <span
      {...(isNamedBeside
        ? { "aria-hidden": true }
        : { role: "img", "aria-label": name, title: name })}
      className={cn(
        "grid size-5 shrink-0 place-items-center rounded-full text-[9.5px] leading-none font-semibold text-foreground select-none dark:text-background",
        isOwn ? OWN_COLOR : colorOf(name),
        className,
      )}
    >
      {letters.toLocaleUpperCase(i18n.language)}
    </span>
  );
}
