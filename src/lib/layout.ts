import { useEffect } from "react";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** Always use the desktop shell, including on phones. */
export function applyDesktopLayout(): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.layout = "desktop";
  document.documentElement.dataset.shell = isTauriRuntime() ? "tauri" : "web";
}

export function useDesktopLayout(): boolean {
  useEffect(() => {
    applyDesktopLayout();
  }, []);
  return true;
}
