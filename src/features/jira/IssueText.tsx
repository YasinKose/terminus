import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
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
 * The site that opens, where it is not the one that the address seems to name:
 * with letters of another alphabet, for example, or something before an `@`.
 */
function otherHost(url: string): string | null {
  const written = /^https?:\/\/([^/?#]*)/i.exec(url)?.[1] ?? "";
  const plain = written.toLowerCase().replace(/:(?:80|443)$/, "");
  try {
    const { host } = new URL(url);
    return host === plain ? null : host;
  } catch {
    // Then no site opens.
    return null;
  }
}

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
  const { t } = useTranslation();
  const host = otherHost(url);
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
      <TooltipContent className="max-w-96 break-all text-wrap">
        <span translate="no">{url}</span>
        {host ? (
          <span className="block font-semibold">
            {t("jira.detail.opensHost", { host })}
          </span>
        ) : null}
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
      <div translate="no" className="font-mono">
        {/* Claude gets it, too. */}
        {block.language ? (
          <p className="mb-[3px] text-[11px] leading-[1.4] text-(--jira-dim)">
            {block.language}
          </p>
        ) : null}
        <pre className="rounded-[7px] border border-border/50 bg-surface-sunken px-3 py-2 font-mono text-[12px] leading-[1.55] whitespace-pre-wrap">
          {block.text}
        </pre>
      </div>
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
  if (block.kind === "rule") return <hr className="my-3 border-border/60" />;
  if (block.kind === "table") return <Table {...block} />;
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

/** With more letters than this, a cell gets several lines. */
const MAX_SHORT_CELL = 24;

/**
 * Whether a box has to scroll sideways. With `overflow-x: auto`, WebKit adds the
 * scroll bar only after all around the box is in its place: the bar then covers
 * the gap to what comes next.
 */
function useIsTooWide(box: RefObject<HTMLElement | null>): boolean {
  const [isTooWide, setTooWide] = useState(false);
  useLayoutEffect(() => {
    const element = box.current;
    const inside = element?.firstElementChild;
    if (!element || !inside) return;
    // Both widths are rounded, not always to the same side.
    const measure = () =>
      setTooWide(element.scrollWidth > element.clientWidth + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observer.observe(inside);
    return () => observer.disconnect();
  }, [box]);
  return isTooWide;
}

/** As wide as it needs to be: what does not fit is scrolled to in its box. */
function Table({ head, rows }: { head: Inline[][]; rows: Inline[][][] }) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const isTooWide = useIsTooWide(box);
  const width = [head, ...rows].reduce(
    (widest, row) => Math.max(widest, row.length),
    0,
  );
  const cells = (row: Inline[][], isHead: boolean) => {
    // A few letters can ask for a table with very many cells that are not there.
    const missing = width - row.length;
    return (missing > 0 ? [...row, []] : row).map((words, column) => {
      const Cell = isHead && words.length > 0 ? "th" : "td";
      return (
        <Cell
          key={column}
          scope={Cell === "th" ? "col" : undefined}
          colSpan={column === row.length ? missing : undefined}
          className={cn(
            "border-l border-border/50 px-2.5 py-1.5 text-left align-top first:border-l-0",
            isHead
              ? "bg-surface-sunken font-semibold text-foreground"
              : "border-t",
          )}
        >
          <div
            className={
              lengthOf(words) > MAX_SHORT_CELL
                ? "min-w-44 max-w-80"
                : "whitespace-nowrap"
            }
          >
            {inline(words)}
          </div>
        </Cell>
      );
    });
  };
  return (
    <div
      ref={box}
      role="group"
      aria-label={t("jira.detail.table")}
      tabIndex={0}
      // Broken anywhere, words would make each column as narrow as a letter.
      className={cn(
        "w-fit max-w-full overscroll-x-contain rounded-[7px] border border-border/50 text-[12.5px] leading-[1.5] [overflow-wrap:break-word] outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
        isTooWide ? "overflow-x-scroll" : "overflow-x-hidden",
      )}
    >
      <table className="border-separate border-spacing-0">
        <thead>
          <tr>{cells(head, true)}</tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>{cells(row, false)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const lengthOf = (parts: Inline[]): number =>
  parts.reduce((sum, part) => {
    if (typeof part === "string") return sum + part.length;
    if (part.kind === "break") return sum;
    if (part.kind === "code") return sum + part.text.length;
    return sum + lengthOf(part.children);
  }, 0);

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
