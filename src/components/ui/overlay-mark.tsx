import { useEffect } from "react"
import { create } from "zustand"

/** How many dialogs and menus are open; they cover what lies behind them. */
export const useOverlays = create<{ open: number }>(() => ({ open: 0 }))

/** Placed inside the content of a dialog or menu, so it lives as long. */
export function OverlayMark() {
  useEffect(() => {
    useOverlays.setState(({ open }) => ({ open: open + 1 }))
    return () => useOverlays.setState(({ open }) => ({ open: open - 1 }))
  }, [])
  return null
}
