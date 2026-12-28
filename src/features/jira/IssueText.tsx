import { useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { openWebUrl } from "@/lib/tauri/links";
import { cn } from "@/lib/utils/cn";
import { parseMarkdown, type Block, type Inline } from "./markdown";

/**
 * A page that opens in the browser. Without an `href`, as no click, key or drag
 * may ever make the window of Terminus go there.
 */
export function WebLink({
  url,
  children,
}: {
  url: string;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <a
          role="link"
          tabIndex={0}
          className="cursor-pointer rounded-[3px] text-primary underline decoration-primary/40 underline-offset-[3px] hover:decoration-primary"
          onClick={() => openWebUrl(url)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.repeat) openWebUrl(url);
          }}
        >
          {children}
        </a>
      </TooltipTrigger>
      {/* Its words can promise another page. */}
      <TooltipContent translate="no" className="max-w-96 break-all text-wrap">
        {url}
      </TooltipContent>
    </Tooltip>
  );
}

/** Larger than the marker of a browser. */
const DOT =
  "relative pl-[23px] before:absolute before:top-[11px] before:left-[5px] before:size-[5px] before:rounded-full before:bg-(--jira-dim)";

/** A text of Jira, drawn from its words alone. */
export function IssueText({
  text,
  issueUrl,
  className,
}: {
  text: string;
  /** Where the rest is, when something cannot be shown. */
  issueUrl: string;
  className?: string;
}) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return (
    <div
      className={cn(
        "max-w-[66ch] space-y-2 text-[13.5px] leading-[1.6] [overflow-wrap:anywhere] text-foreground/90 select-text",
        className,
      )}
    >
      <Blocks blocks={blocks} issueUrl={issueUrl} />
    </div>
  );
}

function Blocks({ blocks, issueUrl }: { blocks: Block[]; issueUrl: string }) {
  return blocks.map((block, index) => (
    <BlockOf key={index} block={block} issueUrl={issueUrl} />
  ));
}

function BlockOf({ block, issueUrl }: { block: Block; issueUrl: string }) {
  const { t } = useTranslation();
  if (block.kind === "paragraph") return <p>{inline(block.children)}</p>;
  if (block.kind === "heading") {
    // Below the title of the issue and that of this part.
    const Heading = (["h4", "h5"] as const)[block.level - 1] ?? "h6";
    return (
      <Heading className="pt-3.5 text-[13px] leading-[1.45] font-semibold text-foreground first:pt-0">
        {inline(block.children)}
      </Heading>
    );
  }
  if (block.kind === "code") {
    return (
      <pre
        translate="no"
        className="rounded-[7px] border border-border/50 bg-surface-sunken px-3 py-2 font-mono text-[12px] leading-[1.55] whitespace-pre-wrap"
      >
        {block.text}
      </pre>
    );
  }
  if (block.kind === "unsupported") {
    return (
      <p className="rounded-[7px] border border-dashed border-border px-3 py-1.5 text-[12.5px] text-muted-foreground">
        {t("jira.detail.unsupported")}{" "}
        <WebLink url={issueUrl}>{t("jira.detail.open")}</WebLink>
      </p>
    );
  }
  const items = block.items.map((item, index) => (
    <li
      key={index}
      className={cn(
        // Far in, there would be no room for the words. The pane scrolls then.
        "min-w-32 space-y-1 py-[3px]",
        block.start === null ? DOT : "pl-1",
      )}
    >
      <Blocks blocks={item} issueUrl={issueUrl} />
    </li>
  ));
  return block.start === null ? (
    <ul className="leading-[1.45]">{items}</ul>
  ) : (
    <ol
      start={block.start}
      className="list-decimal pl-[23px] leading-[1.45] marker:text-muted-foreground marker:tabular-nums"
    >
      {items}
    </ol>
  );
}

const inline = (parts: Inline[]): ReactNode =>
  parts.map((part, index) => {
    if (typeof part === "string") return part;
    if (part.kind === "break") return <br key={index} />;
    if (part.kind === "bold") {
      return (
        <strong key={index} className="font-semibold text-foreground">
          {inline(part.children)}
        </strong>
      );
    }
    if (part.kind === "code") {
      return (
        <code
          key={index}
          translate="no"
          className="rounded-[4px] bg-accent px-[5px] py-px font-mono text-[12.5px]"
        >
          {part.text}
        </code>
      );
    }
    return (
      <WebLink key={index} url={part.url}>
        {inline(part.children)}
      </WebLink>
    );
  });
