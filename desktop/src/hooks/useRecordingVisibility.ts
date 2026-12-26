import { useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "@tauri-apps/api/core";
import type { useSettings } from "./useSettings";

/**
 * "Show in screen recordings" off: keep this window out of recordings and screen shares. Every window
 * that appears over the desktop (pill, task tab, bubble, confetti) calls it for itself. One window
 * doing it for the others misses any that don't exist yet at startup.
 */
export function useRecordingVisibility({ settings, loaded }: Pick<ReturnType<typeof useSettings>, "settings" | "loaded">) {
  useEffect(() => {
    if (!isTauri() || !loaded) return;
    getCurrentWindow().setContentProtected(!settings.showInRecordings).catch((e) => console.error("could not change recording visibility", e));
  }, [loaded, settings.showInRecordings]);
}
