import {
  Component,
  useEffect,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { JiraRequest } from "@/features/ui/uiStore";
import { dropHeldKey, dropMenuKey } from "@/lib/utils/dropHeldKey";
import { isForView, isKeyboardFree } from "./places";

type Props = {
  /** A new one is another try. */
  request: JiraRequest;
  onRetry: () => void;
  onClose: () => void;
  children: ReactNode;
};

/**
 * The view shows what other people write. If that can ever break it, React
 * would take the whole window away, with all terminals in it.
 */
export class JiraBoundary extends Component<Props, { hasFailed: boolean }> {
  state = { hasFailed: false };

  static getDerivedStateFromError() {
    return { hasFailed: true };
  }

  componentDidUpdate({ request }: Props) {
    if (this.state.hasFailed && request !== this.props.request) {
      this.setState({ hasFailed: false });
    }
  }

  render() {
    const { children, onRetry, onClose } = this.props;
    if (!this.state.hasFailed) return children;
    return <Failed onRetry={onRetry} onClose={onClose} />;
  }
}

function Failed({ onRetry, onClose }: Pick<Props, "onRetry" | "onClose">) {
  const { t } = useTranslation();
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    // It can break by itself, while the user types beside it.
    const hadIt = document.activeElement?.closest("[data-jira-area]");
    if (hadIt || isKeyboardFree()) ref.current?.focus();
  }, []);
  useEffect(() => {
    // Not at the element: after a click, nobody can have the keyboard.
    const onKeyDown = (event: KeyboardEvent) => {
      const { key, repeat, shiftKey } = event;
      if (key !== "Escape" || repeat || shiftKey) return;
      if (!ref.current || !isForView(ref.current, event)) return;
      event.preventDefault();
      dropHeldKey(event);
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <section
      ref={ref}
      data-jira
      role="alert"
      tabIndex={-1}
      className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col items-center justify-center gap-4 p-8 text-center outline-none"
    >
      <p className="max-w-sm text-sm text-pretty">{t("jira.failed.title")}</p>
      <div className="flex gap-2">
        <Button type="button" size="sm" onKeyDown={dropMenuKey} onClick={onRetry}>
          {t("jira.failed.again")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onKeyDown={dropMenuKey}
          onClick={onClose}
        >
          {t("common.actions.close")}
        </Button>
      </div>
    </section>
  );
}
