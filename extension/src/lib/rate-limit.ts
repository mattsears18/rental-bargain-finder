const last = new Map<string, number>();
const queues = new Map<string, Promise<unknown>>();

/** Minimum gap between requests to the same host. */
export async function throttle(host: string, minIntervalMs = 250): Promise<void> {
  const prev = queues.get(host) ?? Promise.resolve();
  const next = prev.then(async () => {
    const wait = (last.get(host) ?? 0) + minIntervalMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    last.set(host, Date.now());
  });
  queues.set(host, next.catch(() => undefined));
  await next;
}

export async function fetchThrottled(
  url: string,
  init?: RequestInit,
  minIntervalMs = 250,
  timeoutMs = 12_000,
): Promise<Response> {
  const host = new URL(url).host;
  await throttle(host, minIntervalMs);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } catch (e) {
    if (ctrl.signal.aborted) throw new Error(`timed out after ${Math.round(timeoutMs / 1000)}s (${host})`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
