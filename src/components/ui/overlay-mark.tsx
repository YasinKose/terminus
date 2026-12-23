import { useEffect } from "react"
import { create } from "zustand"

type Overlays = {
  /** How many dialogs and menus are open; they cover what lies behind them. */
  open: number
  /** The workspace navigator is; the keys belong to it. */
  isNavigating: boolean
}

export const useOverlays = create<Overlays>(() => ({
  open: 0,
  isNavigating: false,
}))

/** Placed inside the content of a dialog or menu, so it lives as long. */
export function OverlayMark() {
  useEffect(() => {
    useOverlays.setState(({ open }) => ({ open: open + 1 }))
    return () => useOverlays.setState(({ open }) => ({ open: open - 1 }))
  }, [])
  return null
}
