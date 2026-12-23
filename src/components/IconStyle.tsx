import { IconContext } from "@phosphor-icons/react/dist/lib/context";
import { useMemo, useSyncExternalStore, type ReactNode } from "react";

const SHARP_SCREEN =
  "(min-resolution: 1.5dppx), (-webkit-min-device-pixel-ratio: 1.5)";

const query = () =>
  typeof window.matchMedia === "function"
    ? window.matchMedia(SHARP_SCREEN)
    : null;

function subscribe(onChange: () => void): () => void {
  const media = query();
  media?.addEventListener("change", onChange);
  return () => media?.removeEventListener("change", onChange);
}

/** On a screen with large pixels the thin lines of the icons turn grey. */
export function IconStyle({ children }: { children: ReactNode }) {
  const isSharp = useSyncExternalStore(
    subscribe,
    () => query()?.matches ?? true,
  );
  const style = useMemo(
    () => ({
      color: "currentColor",
      size: "1em",
      weight: isSharp ? ("regular" as const) : ("bold" as const),
      mirrored: false,
    }),
    [isSharp],
  );
  return <IconContext.Provider value={style}>{children}</IconContext.Provider>;
}
