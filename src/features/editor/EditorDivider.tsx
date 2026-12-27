import { useRef, useState, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";

const KEY_STEP = 8;

type EditorDividerProps = {
  width: number;
  minWidth: number;
  maxWidth: number;
  /** The one of now. `width` is what was drawn last. */
  currentWidth: () => number;
  /** Too much or too little is allowed: the editor keeps within its limits. */
  onResize: (width: number) => void;
  /** The user has let go of it. */
  onDone: () => void;
};

/** Like the divider between two terminals, in the gap beside them. */
export function EditorDivider({
  width,
  minWidth,
  maxWidth,
  currentWidth,
  onResize,
  onDone,
}: EditorDividerProps) {
  const { t } = useTranslation();
  const startRef = useRef<{ x: number; width: number } | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const start = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    // Otherwise the text beside it would be selected.
    event.preventDefault();
    if (typeof event.currentTarget.setPointerCapture === "function") {
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    startRef.current = { x: event.clientX, width: currentWidth() };
    setIsDragging(true);
  };
  const stop = () => {
    if (!startRef.current) return;
    startRef.current = null;
    setIsDragging(false);
    onDone();
  };

  return (
    <div
      role="separator"
      aria-label={t("editor.resize")}
      aria-orientation="vertical"
      aria-valuemin={minWidth}
      aria-valuemax={maxWidth}
      aria-valuenow={width}
      tabIndex={0}
      className="absolute inset-y-0 -left-1.5 z-10 w-1.5 cursor-col-resize touch-none bg-background outline-none transition-colors duration-150 hover:bg-ring/40 focus-visible:bg-ring/45 active:bg-ring/70"
      onPointerDown={start}
      onPointerMove={(event) => {
        const from = startRef.current;
        if (from) onResize(from.width + from.x - event.clientX);
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onKeyDown={(event) => {
        const next = {
          ArrowLeft: currentWidth() + KEY_STEP,
          ArrowRight: currentWidth() - KEY_STEP,
          Home: minWidth,
          End: maxWidth,
        }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        onResize(next);
      }}
      onKeyUp={onDone}
      onBlur={onDone}
    >
      {/* Keeps the pointer from the terminals, and its shape. */}
      {isDragging ? (
        <div aria-hidden className="fixed inset-0 z-50 cursor-col-resize" />
      ) : null}
    </div>
  );
}
