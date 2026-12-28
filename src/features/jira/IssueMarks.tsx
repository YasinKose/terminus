import type { ReactNode } from "react";
import type { JiraStatus } from "@/lib/tauri/jira";
import { foldCase } from "@/lib/utils/foldCase";
import { cn } from "@/lib/utils/cn";

/*
 * The header of every terminal has one of these, so nothing of the Jira view
 * belongs in here.
 */

/** Without its accents and in lower case. */
const plain = (name: string) =>
  foldCase(name.normalize("NFD").replace(/\p{M}/gu, "")).trim();

type Look = { color: string; sign: ReactNode };

/** What is drawn on a tile, light in every palette. */
const TILE = "stroke-background dark:stroke-foreground";
const TILE_FILL = "fill-background dark:fill-foreground";
const ROUND = {
  fill: "none",
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

/**
 * Hues of the palette, but all tiles are about as light as each other, so that
 * the sign on them can be read in every one.
 */
const TYPES = {
  bug: {
    color: "fill-[oklch(from_var(--terminal-red)_0.63_0.18_h)]",
    sign: <circle cx="7" cy="7" r="2.6" className={TILE_FILL} />,
  },
  story: {
    color: "fill-[oklch(from_var(--terminal-green)_0.65_0.13_h)]",
    sign: <path d="M4.6 3.4h4.8v7.2L7 8.7l-2.4 1.9z" className={TILE_FILL} />,
  },
  task: {
    color: "fill-[oklch(from_var(--terminal-blue)_0.63_0.16_h)]",
    sign: (
      <path d="M4 7.2l2.1 2L10 5" strokeWidth="1.6" {...ROUND} className={TILE} />
    ),
  },
  subtask: {
    color: "fill-[oklch(from_var(--terminal-blue)_0.63_0.16_h)]",
    sign: (
      <path
        d="M3.8 3.8h4v4h-4zM10.2 6.4v3.8H6.4"
        strokeWidth="1.4"
        {...ROUND}
        className={TILE}
      />
    ),
  },
  epic: {
    color: "fill-[oklch(from_var(--terminal-magenta)_0.63_0.16_h)]",
    sign: (
      <path d="M8 2.8L4.2 7.7h2.5L6 11.2l3.8-4.9H7.3z" className={TILE_FILL} />
    ),
  },
  other: {
    color: "fill-[oklch(from_var(--muted-foreground)_0.58_c_h)]",
    sign: <path d="M4.4 7h5.2" strokeWidth="1.6" {...ROUND} className={TILE} />,
  },
} satisfies Record<string, Look>;

const PRIORITIES = {
  highest: {
    color: "stroke-status-danger",
    sign: <path d="M3 7l4-3.6L11 7M3 10.8l4-3.6 4 3.6" />,
  },
  high: {
    color: "stroke-status-danger",
    sign: <path d="M3 8.6l4-3.6 4 3.6" />,
  },
  medium: {
    color: "stroke-status-warning",
    sign: <path d="M3 5.4h8M3 8.8h8" />,
  },
  low: {
    color: "stroke-(--terminal-blue)",
    sign: <path d="M3 5.4L7 9l4-3.6" />,
  },
  lowest: {
    color: "stroke-(--terminal-blue)",
    sign: <path d="M3 3.2l4 3.6 4-3.6M3 7l4 3.6L11 7" />,
  },
  other: { color: "stroke-muted-foreground/60", sign: <path d="M5 7h4" /> },
} satisfies Record<string, Look>;

/** What Jira itself calls them, in English and in Turkish. */
const TYPE_NAMES = new Map<string, keyof typeof TYPES>([
  ["bug", "bug"],
  ["hata", "bug"],
  ["story", "story"],
  ["user story", "story"],
  ["hikaye", "story"],
  ["kullanici hikayesi", "story"],
  ["task", "task"],
  ["gorev", "task"],
  ["sub-task", "subtask"],
  ["subtask", "subtask"],
  ["alt gorev", "subtask"],
  ["epic", "epic"],
  ["epik", "epic"],
]);
const PRIORITY_NAMES = new Map<string, keyof typeof PRIORITIES>([
  ["highest", "highest"],
  ["en yuksek", "highest"],
  ["blocker", "highest"],
  ["critical", "highest"],
  ["high", "high"],
  ["yuksek", "high"],
  ["major", "high"],
  ["medium", "medium"],
  ["orta", "medium"],
  ["low", "low"],
  ["dusuk", "low"],
  ["minor", "low"],
  ["lowest", "lowest"],
  ["en dusuk", "lowest"],
  ["trivial", "lowest"],
]);

function statusSign(category: JiraStatus["category"]): ReactNode {
  if (category === "done") {
    return (
      <>
        <circle cx="7" cy="7" r="6.4" className="fill-status-success" />
        <path
          d="M4.2 7.2l2 2 3.7-4"
          strokeWidth="1.6"
          {...ROUND}
          className="stroke-background"
        />
      </>
    );
  }
  const isGoing = category === "indeterminate";
  return (
    <>
      <circle
        cx="7"
        cy="7"
        r="5.6"
        fill="none"
        strokeWidth="1.5"
        className={
          isGoing ? "stroke-(--terminal-blue)" : "stroke-muted-foreground/75"
        }
      />
      {isGoing ? (
        <path d="M7 3.6a3.4 3.4 0 0 1 0 6.8z" className="fill-(--terminal-blue)" />
      ) : null}
    </>
  );
}

type IssueMarkProps = {
  /** What it is called in Jira. Null when that is not known. */
  name: string | null;
  /** The words beside it say the same. */
  isNamedBeside?: boolean;
  className?: string;
} & (
  | { kind: "type" | "priority" }
  /** Every Jira has other names, but only these three classes. */
  | { kind: "status"; category: JiraStatus["category"] }
);

/** The small signs of Jira, 14 px large. Each one tells its name. */
export function IssueMark(props: IssueMarkProps) {
  const { kind, name, isNamedBeside = false, className } = props;
  const known = plain(name ?? "");
  let sign: string;
  let drawing: ReactNode;
  if (kind === "status") {
    sign = props.category;
    drawing = statusSign(props.category);
  } else if (kind === "type") {
    const type = TYPE_NAMES.get(known) ?? "other";
    sign = type;
    drawing = (
      <>
        <rect width="14" height="14" rx="3" className={TYPES[type].color} />
        {TYPES[type].sign}
      </>
    );
  } else {
    const priority = PRIORITY_NAMES.get(known) ?? "other";
    sign = priority;
    drawing = (
      <g strokeWidth="1.7" {...ROUND} className={PRIORITIES[priority].color}>
        {PRIORITIES[priority].sign}
      </g>
    );
  }

  const isSilent = name === null || isNamedBeside;
  return (
    <svg
      viewBox="0 0 14 14"
      data-sign={sign}
      className={cn("size-3.5 shrink-0", className)}
      {...(isSilent
        ? { "aria-hidden": true }
        : { role: "img", "aria-label": name })}
    >
      {isSilent ? null : <title>{name}</title>}
      {drawing}
    </svg>
  );
}
