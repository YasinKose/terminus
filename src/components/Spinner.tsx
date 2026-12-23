import { cn } from "@/lib/utils/cn";
import { DotMark } from "./DotMark";

/** Something is on its way. The words beside it say what. */
export function Spinner({ className }: { className?: string }) {
  return <DotMark shape="working" className={cn("text-primary", className)} />;
}
