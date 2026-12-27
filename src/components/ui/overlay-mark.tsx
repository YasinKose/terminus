import { useEffect, useLayoutEffect } from "react"
import { create } from "zustand"

type Overlays = {
  /** How many dialogs and menus are open; they cover what lies behind them. */
  open: number
  /** The user goes through the terminals; the keys belong to that list. */
  isNavigating: boolean
  /**
   * What had the keyboard before the first of them opened. Null when none is
   * open and the keyboard was given back.
   */
  from: Element | null
}

export const useOverlays = create<Overlays>(() => ({
  open: 0,
  isNavigating: false,
  from: null,
}))

/** When one opens another, as the palette does, the first one counts. */
function noteFrom(): void {
  useOverlays.setState((now) =>
    now.from ? now : { from: document.activeElement ?? document.body },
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
