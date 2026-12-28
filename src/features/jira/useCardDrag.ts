import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { swallowClick, swallowClickOf } from "@/lib/utils/swallowClick";
import { edgeStep, placeAt, type Point } from "./dragPlace";

const START_DISTANCE = 5;
/** After a pause, such as that of a busy page, it does not jump. */
const MAX_FRAME_MS = 50;

const columnsIn = (board: Element) => [
  ...board.querySelectorAll<HTMLElement>("[data-column]"),
];

type CardDrag = {
  /** Whether the card can be carried now. */
  canStart: (key: string) => boolean;
  /** Whether it can be put into this column. */
  takes: (column: string, key: string) => boolean;
  /** It has just been taken up. */
  onStart: (key: string) => void;
  /** It was let go over a column that takes it. */
  onDrop: (column: string, key: string) => void;
};

/**
 * Carries a card of the board with the first button of the mouse; a press without
 * movement stays a click. It listens at the window and captures nothing, so it
 * ends as well when the card itself is drawn anew or has gone meanwhile.
 */
export function useCardDrag(
  board: RefObject<HTMLElement | null>,
  options: CardDrag,
) {
  const [carried, setCarried] = useState<{ key: string; width: number } | null>(
    null,
  );
  /** The column under the pointer, if it takes the card. */
  const [over, setOver] = useState<string | null>(null);
  /** What follows the pointer. */
  const image = useRef<HTMLDivElement>(null);
  /** Where its corner is. Not a state: it changes with every movement. */
  const corner = useRef<Point>({ x: 0, y: 0 });
  const cancelRef = useRef<(() => void) | null>(null);
  const latest = useRef(options);
  useLayoutEffect(() => {
    latest.current = options;
  });

  const draw = () => {
    const { x, y } = corner.current;
    if (image.current) image.current.style.translate = `${x}px ${y}px`;
  };
  useLayoutEffect(draw, [carried]);
  const cancel = useCallback(() => cancelRef.current?.(), []);
  useEffect(() => cancel, [cancel]);

  const onPointerDown = (down: ReactPointerEvent<HTMLElement>) => {
    const { target, pointerId, pointerType, button, ctrlKey } = down;
    // With Ctrl, a Mac opens the menu of the other button. A finger scrolls.
    if (button !== 0 || ctrlKey || pointerType === "touch") return;
    if (!(target instanceof Element)) return;
    const card = target.closest<HTMLElement>("[data-card]");
    /** Another button in it, or the question whether it is to stay here. */
    const isOther =
      target.closest("button:not([data-issue]), [data-jira-question]") !== null;
    const key = card?.dataset.card;
    if (!card || !key || isOther || !latest.current.canStart(key)) return;

    cancelRef.current?.();
    const start: Point = { x: down.clientX, y: down.clientY };
    const { left, top, width } = card.getBoundingClientRect();
    let point = start;
    let isCarried = false;
    let column: string | null = null;
    let frame = 0;

    const follow = () => {
      corner.current = {
        x: left + point.x - start.x,
        y: top + point.y - start.y,
      };
      draw();
      if (!board.current) return;
      const columns = columnsIn(board.current);
      const at = placeAt(
        point,
        board.current.getBoundingClientRect(),
        columns.map((one) => one.getBoundingClientRect()),
      );
      const id = columns[at]?.dataset.column ?? null;
      const next = id !== null && latest.current.takes(id, key) ? id : null;
      if (next === column) return;
      column = next;
      // Drawn at once: the card can be let go before React would do it, and goes
      // only to the column that is lit.
      flushSync(() => setOver(next));
    };

    /** The pointer can stand still meanwhile. */
    const scroll = (ms: number) => {
      const whole = board.current;
      if (!whole) return;
      const area = whole.getBoundingClientRect();
      const columns = columnsIn(whole);
      const boxes = columns.map((one) => one.getBoundingClientRect());
      const cards = columns[placeAt(point, area, boxes)]?.querySelector("ul");
      if (cards) {
        const { top: from, bottom: to } = cards.getBoundingClientRect();
        cards.scrollTop += edgeStep(point.y, from, to, ms);
      }
      if (point.y < area.top || point.y >= area.bottom) return;
      const step = edgeStep(point.x, area.left, area.right, ms);
      if (step !== 0) whole.scrollLeft += step;
    };
    let before = 0;
    const run = (now: number) => {
      // First, as what is drawn below can end all of this.
      frame = requestAnimationFrame(run);
      if (before > 0) scroll(Math.min(now - before, MAX_FRAME_MS));
      before = now;
      // The columns move also by themselves, as they get wider, or by the wheel.
      follow();
    };

    const move = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      // It was let go where nobody has told it.
      if ((event.buttons & 1) === 0) {
        cancelNow();
        return;
      }
      point = { x: event.clientX, y: event.clientY };
      if (!isCarried) {
        const distance = Math.hypot(point.x - start.x, point.y - start.y);
        if (distance < START_DISTANCE) return;
        // Something else can have begun since it was pressed.
        if (!latest.current.canStart(key)) {
          stop();
          return;
        }
        isCarried = true;
        document.documentElement.dataset.cardDrag = "true";
        latest.current.onStart(key);
        setCarried({ key, width });
        frame = requestAnimationFrame(run);
      }
      follow();
    };
    const up = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      if (isCarried) {
        // Else it is the column that the user has seen lit.
        if (event.clientX !== point.x || event.clientY !== point.y) {
          point = { x: event.clientX, y: event.clientY };
          follow();
        }
        swallowClick();
      }
      const to = column;
      stop();
      if (to !== null) latest.current.onDrop(to, key);
    };
    const pointerCancel = (event: PointerEvent) => {
      if (event.pointerId === pointerId) stop();
    };
    const keyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !isCarried) return;
      event.preventDefault();
      event.stopPropagation();
      cancelNow();
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", pointerCancel);
      window.removeEventListener("keydown", keyDown, true);
      window.removeEventListener("blur", cancelNow);
      delete document.documentElement.dataset.cardDrag;
      cancelRef.current = null;
      column = null;
      setCarried(null);
      setOver(null);
    };
    /** While the button is down: letting go would open the issue. */
    const cancelNow = () => {
      if (isCarried) swallowClickOf(pointerId);
      stop();
    };

    cancelRef.current = cancelNow;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", pointerCancel);
    window.addEventListener("keydown", keyDown, true);
    window.addEventListener("blur", cancelNow);
  };

  return { carried, over, image, onPointerDown, cancel };
}
