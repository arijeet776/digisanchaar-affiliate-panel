import { useEffect, useRef } from "react";

/**
 * Re-runs `refresh` every `intervalMs` and whenever the tab becomes visible
 * or the window regains focus, so data updates without a manual page reload.
 * Ticks are skipped while the tab is hidden to avoid needless API calls.
 */
export function useAutoRefresh(refresh: () => unknown, intervalMs = 30_000) {
  const latest = useRef(refresh);
  latest.current = refresh;

  useEffect(() => {
    const run = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      try {
        const result = latest.current();
        // Async loaders are not awaited here, so a rejection would otherwise be unhandled.
        if (result instanceof Promise) result.catch(() => {});
      } catch {
        /* a failed refresh must never break the page */
      }
    };
    const id = window.setInterval(run, intervalMs);
    document.addEventListener("visibilitychange", run);
    window.addEventListener("focus", run);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", run);
      window.removeEventListener("focus", run);
    };
  }, [intervalMs]);
}
