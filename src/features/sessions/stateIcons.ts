import {
  Activity,
  BellDot,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleHelp,
  LoaderCircle,
  LogOut,
  SquareTerminal,
  type LucideIcon,
} from "lucide-react";
import type { WorkState } from "./rowState";

export const STATE_ICONS: Record<
  WorkState,
  { Icon: LucideIcon; className: string }
> = {
  blocked: { Icon: CircleHelp, className: "text-status-warning" },
  failed: { Icon: CircleAlert, className: "text-status-danger" },
  notice: { Icon: BellDot, className: "text-status-warning" },
  finished: { Icon: CircleCheck, className: "text-status-success" },
  working: {
    Icon: LoaderCircle,
    className: "text-primary animate-spin motion-reduce:animate-none",
  },
  active: { Icon: Activity, className: "text-status-success" },
  unread: { Icon: CircleDot, className: "text-status-info" },
  quiet: { Icon: SquareTerminal, className: "text-muted-foreground" },
  idle: { Icon: SquareTerminal, className: "text-muted-foreground" },
  unknown: { Icon: SquareTerminal, className: "text-muted-foreground" },
  exited: { Icon: LogOut, className: "text-muted-foreground" },
  notStarted: { Icon: CircleDashed, className: "text-muted-foreground" },
};
