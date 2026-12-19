/** Poll only while a workspace is visible and the browser reports connectivity.
 * Runs at most one request at a time and resumes immediately after tab/network recovery.
 */
export function getPollingDelay(intervalMs: number, failures = 0): number {
  const baseDelay = Math.max(2_000, Math.min(intervalMs, 120_000));
  return Math.min(baseDelay * 2 ** Math.max(0, Math.min(failures, 3)), baseDelay * 4);
}

export function startVisiblePolling(callback: () => void | Promise<void>, intervalMs: number): () => void {
  const baseDelay = getPollingDelay(intervalMs, 0);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let inFlight = false;
  let failures = 0;

  const clear = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const schedule = (delay = baseDelay) => {
    clear();
    if (!stopped) timer = setTimeout(() => void tick(), delay);
  };
  const tick = async () => {
    if (stopped) return;
    if (document.visibilityState === "hidden" || navigator.onLine === false) {
      schedule(baseDelay);
      return;
    }
    if (inFlight) {
      schedule(baseDelay);
      return;
    }
    inFlight = true;
    try {
      await callback();
      failures = 0;
    } catch {
      failures = Math.min(failures + 1, 3);
    } finally {
      inFlight = false;
      schedule(getPollingDelay(baseDelay, failures));
    }
  };
  const resume = () => {
    if (document.visibilityState !== "hidden" && navigator.onLine !== false) void tick();
  };
  document.addEventListener("visibilitychange", resume);
  window.addEventListener("online", resume);
  schedule(baseDelay);
  return () => {
    stopped = true;
    clear();
    document.removeEventListener("visibilitychange", resume);
    window.removeEventListener("online", resume);
  };
}
