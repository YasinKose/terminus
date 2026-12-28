import {
  ToolbarIconButton,
  type ToolbarIconButtonProps,
} from "@/components/chrome/ToolbarIconButton";
import { cn } from "@/lib/utils/cn";

/** A little smaller than those of the window, as all else in this view. */
export function JiraButton({ className, ...props }: ToolbarIconButtonProps) {
  return (
    <ToolbarIconButton
      className={cn("size-7 rounded-[7px]", className)}
      {...props}
    />
  );
}
