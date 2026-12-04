// "Install app" (PWA) support: captures the browser's install prompt for a custom button.
import { useEffect, useState, useCallback } from "react";

// Chrome's non-standard install prompt event (not in TS DOM types).
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

// Capture at module level so we never miss the event
let deferredPrompt: BeforeInstallPromptEvent | null = null;
const listeners = new Set<(v: boolean) => void>();

// Browser says the app is installable: stash the prompt and notify mounted hooks.
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredPrompt = e as BeforeInstallPromptEvent;
  listeners.forEach((fn) => fn(true));
});

// Installed — hide the install button everywhere.
window.addEventListener("appinstalled", () => {
  deferredPrompt = null;
  listeners.forEach((fn) => fn(false));
});

/** Returns `canInstall` (show the button?) and `install()` (opens the native prompt). */
export function usePwaInstall() {
  const isStandalone = window.matchMedia("(display-mode: standalone)").matches;
  const [canInstall, setCanInstall] = useState(!isStandalone && !!deferredPrompt);

  // Subscribe to installability changes while mounted.
  useEffect(() => {
    listeners.add(setCanInstall);
    // Sync in case event fired between module load and mount
    if (deferredPrompt && !isStandalone) setCanInstall(true);
    return () => { listeners.delete(setCanInstall); };
  }, [isStandalone]);

  // Show the native install prompt (a prompt can only be used once).
  const install = useCallback(async () => {
    if (!deferredPrompt) return;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === "accepted") setCanInstall(false);
    deferredPrompt = null;
  }, []);

  return { canInstall, install };
}
