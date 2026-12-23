import { cn } from "@/lib/utils/cn";

const MARKED = /(\*\*[^*\n]+\*\*|`[^`\n]+`)/;

/** What an agent wrote, with its bold words and its code. */
export function AgentText({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  return (
    <span className={cn("break-words whitespace-pre-wrap", className)}>
      {text.split(MARKED).map((part, index) => {
        if (index % 2 === 0) return part;
        return part.startsWith("`") ? (
          <code
            key={index}
            className="rounded bg-muted px-1 py-px font-mono text-[0.92em]"
          >
            {part.slice(1, -1)}
          </code>
        ) : (
          <strong key={index} className="font-semibold">
            {part.slice(2, -2)}
          </strong>
        );
      })}
    </span>
  );
}
