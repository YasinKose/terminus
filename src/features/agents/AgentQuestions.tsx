import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { Spinner } from "@/components/Spinner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { goToTerminal } from "@/features/notifications/goToTerminal";
import { useUiStore } from "@/features/ui/uiStore";
import { dropHeldKey } from "@/lib/utils/dropHeldKey";
import { isComposing } from "@/lib/utils/isComposing";
import { QuestionCard, type Begun } from "./QuestionCard";
import { useQuestions } from "./questionQueue";
import { useMeantKeys } from "./useMeantKeys";

/** What agents ask the user, one after the other, and where to answer it. */
export function AgentQuestions() {
  const { t } = useTranslation();
  const request = useUiStore((s) => s.questions);
  const close = useUiStore((s) => s.closeQuestions);
  return (
    <Dialog
      open={request !== null}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-[44rem] sm:p-0"
        onEscapeKeyDown={(event) => {
          // In its terminal, Escape would turn the question down.
          if (isComposing(event)) event.preventDefault();
          else dropHeldKey(event);
        }}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{t("agents.title")}</DialogTitle>
          <DialogDescription>{t("agents.description")}</DialogDescription>
        </DialogHeader>
        <Questions request={request} onClose={close} />
      </DialogContent>
    </Dialog>
  );
}

function Questions({
  request,
  onClose,
}: {
  request: { first: string | null } | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const questions = useQuestions(request);
  const { open, current, isGone, hasOther, before, total, go } = questions;
  const [begun] = useState<Begun>(() => new Map());
  // An answer takes a while, and others can ask something meanwhile.
  const latest = useRef(questions);
  useEffect(() => {
    latest.current = questions;
  }, [questions]);

  const goOn = (type: "answered" | "next") => {
    if (latest.current.hasOther) {
      go({ type });
      return;
    }
    dropHeldKey({ key: "Enter", code: "" });
    onClose();
  };

  if (!current) {
    return (
      <Message onEnter={onClose}>
        {open ? t("agents.nobody") : <Spinner />}
      </Message>
    );
  }
  return (
    <QuestionCard
      key={current.key}
      question={current}
      begun={begun}
      isGone={isGone}
      hasOther={hasOther}
      before={before}
      total={total}
      onAnswered={() => goOn("answered")}
      onNext={() => goOn("next")}
      onOpen={() => {
        dropHeldKey({ key: "Enter", code: "" });
        goToTerminal(current.terminal.sessionId);
        onClose();
      }}
    />
  );
}

/** Nobody asks anything, or it is not known yet. */
function Message({
  children,
  onEnter,
}: {
  children: ReactNode;
  onEnter: () => void;
}) {
  const { t } = useTranslation();
  const element = useRef<HTMLDivElement>(null);
  const isMeant = useMeantKeys("");
  useLayoutEffect(() => element.current?.focus(), []);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (!isMeant(event)) return;
    dropHeldKey(event.nativeEvent);
    onEnter();
  };
  return (
    <div
      ref={element}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className="flex min-h-14 items-center gap-3 px-4 py-3 text-[13px] text-muted-foreground outline-none"
    >
      <p role="status" className="min-w-0 flex-1 text-pretty">
        {children}
      </p>
      <Button type="button" size="sm" variant="outline" onClick={onEnter}>
        {t("common.actions.close")}
      </Button>
    </div>
  );
}
