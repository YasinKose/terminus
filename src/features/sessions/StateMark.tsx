import { DotMark, type DotShape } from "@/components/DotMark";
import { cn } from "@/lib/utils/cn";
import type { WorkState } from "./rowState";

const MARKS: Record<WorkState, [DotShape, string]> = {
  blocked: ["exclamation", "text-status-warning"],
  failed: ["cross", "text-status-danger"],
  notice: ["diamond", "text-status-warning"],
  finished: ["check", "text-status-success"],
  working: ["working", "text-primary"],
  active: ["lines", "text-status-info"],
  unread: ["lines", "text-status-info"],
  quiet: ["dash", "text-muted-foreground"],
  idle: ["dash", "text-muted-foreground"],
  unknown: ["points", "text-muted-foreground"],
  exited: ["square", "text-muted-foreground"],
  stopped: ["bars", "text-muted-foreground"],
  notStarted: ["square", "text-muted-foreground"],
};

/** How it goes in a terminal, the same wherever that terminal is shown. */
export function StateMark({
  state,
  className,
}: {
  state: WorkState;
  className?: string;
}) {
  const [shape, color] = MARKS[state];
  return <DotMark shape={shape} className={cn(color, className)} />;
}
