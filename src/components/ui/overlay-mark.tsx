import { useEffect, useLayoutEffect } from "react"
import { create } from "zustand"

type Overlays = {
  /** How many dialogs and menus are open; they cover what lies behind them. */
  open: number
  /** The user goes through the terminals; the keys belong to that list. */
  isNavigating: boolean
  /**
   * What had the keyboard before the first of them opened, and all that it was
   * in, as it can be gone when they close. Null when none is open and the
   * keyboard was given back.
   */
  from: Element[] | null
}

export const useOverlays = create<Overlays>(() => ({
  open: 0,
  isNavigating: false,
  from: null,
}))

function withParents(element: Element | null): Element[] {
  const places: Element[] = []
  for (let at = element; at; at = at.parentElement) places.push(at)
  return places
}

let hadItLast: Element | null = null
document.addEventListener(
  "focusin",
  ({ target }) => {
    if (target instanceof Element) hadItLast = target
  },
  true,
)

function whoHasKeyboard(): Element | null {
  const now = document.activeElement
  if (now && now !== document.body) return now
  // In WebKit, a click on a button takes it away and gives it to nobody.
  return hadItLast?.isConnected ? hadItLast : null
}

/** When one opens another, as the palette does, the first one counts. */
function noteFrom(): void {
  useOverlays.setState((now) =>
    now.from ? now : { from: withParents(whoHasKeyboard()) },
  )
}

/**
 * For a command of the palette: while something is open, nothing behind it can
 * get the keyboard. When it closes, this counts and not who had it before.
 */
export function passKeyboardTo(element: Element | null): void {
  useOverlays.setState((now) =>
    now.from ? { from: withParents(element) } : now,
  )
}

/** Placed inside the content of a dialog or menu, so it lives as long. */
export function OverlayMark() {
  // Before a field beside it takes the keyboard.
  useLayoutEffect(noteFrom, [])
  useEffect(() => {
    useOverlays.setState(({ open }) => ({ open: open + 1 }))
    return () => {
      useOverlays.setState(({ open }) => ({ open: open - 1 }))
      // After who gives the keyboard back.
      window.setTimeout(() =>
        useOverlays.setState((now) => (now.open > 0 ? now : { from: null })),
      )
    }
  }, [])
  return null
}
