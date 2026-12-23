import { useEffect, useId, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { CheckIcon } from "@/components/icons";
import type { AgentQuestion } from "@/lib/tauri/claude";
import { cn } from "@/lib/utils/cn";
import { AgentText } from "./AgentText";
import { ownNumber, type Draft } from "./answers";

const ROW =
  "flex items-start gap-3 rounded-lg border px-3 py-2.5 transition-colors duration-150";

type Change = (update: (draft: Draft) => Draft) => void;

/** The options of a question, and the field for an answer of one's own. */
export function AnswerFields({
  asked,
  askedId,
  draft,
  isReadOnly,
  list,
  field,
  onPick,
  onChange,
}: {
  asked: AgentQuestion;
  askedId: string;
  draft: Draft;
  isReadOnly: boolean;
  /** Has the keyboard while the user goes through the options. */
  list: RefObject<HTMLDivElement | null>;
  field: RefObject<HTMLTextAreaElement | null>;
  onPick: (number: number) => void;
  onChange: Change;
}) {
  const id = useId();
  const { question, options, multiSelect } = asked;
  const own = ownNumber(asked);
  return (
    <div className="flex shrink-0 flex-col gap-1">
      <div
        ref={list}
        role="listbox"
        tabIndex={0}
        aria-label={question}
        aria-multiselectable={multiSelect}
        aria-disabled={isReadOnly}
        aria-activedescendant={
          draft.cursor === own ? undefined : `${id}-${draft.cursor}`
        }
        className="flex flex-col gap-1 outline-none"
        onFocus={() =>
          onChange((now) =>
            now.cursor === own ? { ...now, cursor: own - 1 } : now,
          )
        }
      >
        {options.map(({ label, description }, index) => (
          <Option
            key={index}
            id={`${id}-${index + 1}`}
            number={index + 1}
            label={label}
            description={description}
            isCurrent={draft.cursor === index + 1}
            isChosen={
              multiSelect
                ? draft.chosen.includes(index + 1)
                : draft.cursor === index + 1
            }
            hasMark={multiSelect}
            onPick={() => onPick(index + 1)}
          />
        ))}
      </div>
      <OwnAnswer
        askedId={askedId}
        draft={draft}
        number={own}
        cursor={own}
        isActive={draft.cursor === own}
        isReadOnly={isReadOnly}
        hasMark={multiSelect}
        field={field}
        onChange={onChange}
      />
    </div>
  );
}

function Option({
  id,
  number,
  label,
  description,
  isCurrent,
  isChosen,
  hasMark,
  onPick,
}: {
  id: string;
  number: number;
  label: string;
  description: string;
  isCurrent: boolean;
  isChosen: boolean;
  hasMark: boolean;
  onPick: () => void;
}) {
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (isCurrent) element.current?.scrollIntoView?.({ block: "nearest" });
  }, [isCurrent]);
  return (
    <div
      ref={element}
      id={id}
      role="option"
      aria-selected={isChosen}
      onClick={onPick}
      className={cn(
        ROW,
        "cursor-pointer border-transparent",
        isChosen ? "bg-primary/15" : "hover:bg-accent/60",
        isCurrent && "border-primary/70",
      )}
    >
      <Chip number={number} isChecked={hasMark && isChosen} />
      <span className="min-w-0 flex-1 text-[13px] leading-5">
        <AgentText text={label} className="font-medium" />
        {description ? (
          <AgentText
            text={description}
            className="block text-xs text-muted-foreground"
          />
        ) : null}
      </span>
    </div>
  );
}

function Chip({ number, isChecked }: { number: number; isChecked: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "mt-px inline-flex h-[1.15rem] w-5 shrink-0 items-center justify-center rounded border font-mono text-[10px]",
        isChecked
          ? "border-primary bg-primary text-primary-foreground"
          : "border-border bg-muted text-muted-foreground",
      )}
    >
      {isChecked ? <CheckIcon className="size-3" /> : number}
    </span>
  );
}

/** What the user answers in their own words. */
export function OwnAnswer({
  askedId,
  draft,
  number,
  cursor,
  isActive,
  isReadOnly,
  hasMark = false,
  field,
  onChange,
}: {
  /** The element with what is asked. */
  askedId: string;
  draft: Draft;
  /** Null where there is nothing else to choose. */
  number: number | null;
  /** Where the user is when they write here. */
  cursor: number;
  isActive: boolean;
  isReadOnly: boolean;
  hasMark?: boolean;
  field: RefObject<HTMLTextAreaElement | null>;
  onChange: Change;
}) {
  const { t } = useTranslation();
  const isWritten = draft.own.trim() !== "";
  return (
    <label
      className={cn(
        ROW,
        "cursor-text",
        isActive ? "border-primary/70" : "border-transparent hover:bg-accent/60",
        (number === null || (isWritten && (hasMark || isActive))) &&
          "bg-primary/10",
      )}
    >
      {number === null ? null : (
        <Chip number={number} isChecked={hasMark && isWritten} />
      )}
      <textarea
        ref={field}
        name="own-answer"
        rows={1}
        spellCheck={false}
        readOnly={isReadOnly}
        aria-label={t("agents.own")}
        aria-describedby={askedId}
        placeholder={t("agents.ownPlaceholder")}
        value={draft.own}
        className="field-sizing-content max-h-[25dvh] min-h-5 min-w-0 flex-1 resize-none bg-transparent text-[13px] leading-5 text-foreground outline-none placeholder:text-muted-foreground"
        onFocus={() => onChange((now) => ({ ...now, cursor }))}
        onChange={({ target: { value } }) =>
          onChange((now) => ({ ...now, cursor, own: value }))
        }
      />
    </label>
  );
}
