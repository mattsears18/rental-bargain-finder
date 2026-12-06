const mem = new Map<string, { exp: number; value: unknown }>();

function storage(): chrome.storage.LocalStorageArea | undefined {
  try {
    return globalThis.chrome?.storage?.local;
  } catch {
    return undefined;
  }
}

export async function cacheGet<T>(key: string): Promise<T | undefined> {
  const now = Date.now();
  const hit = mem.get(key);
  if (hit && hit.exp > now) return hit.value as T;
  const st = storage();
  if (!st) return undefined;
  const got = await st.get(key);
  const row = got[key] as { exp: number; value: T } | undefined;
  if (row && row.exp > now) {
    mem.set(key, row);
    return row.value;
  }
  return undefined;
}

export async function cacheSet<T>(key: string, value: T, ttlMs: number): Promise<void> {
  const row = { exp: Date.now() + ttlMs, value };
  mem.set(key, row);
  const st = storage();
  if (st) await st.set({ [key]: row });
}

export function coordKey(lat: number, lon: number, decimals = 4): string {
  return `${lat.toFixed(decimals)},${lon.toFixed(decimals)}`;
}

export const TTL = {
  land: 7 * 24 * 60 * 60 * 1000,
  census: 30 * 24 * 60 * 60 * 1000,
  parcel: 7 * 24 * 60 * 60 * 1000,
};

/** Forget "service was down" markers so a manual retry actually retries. */
export async function cacheClearMisses(): Promise<void> {
  for (const k of [...mem.keys()]) if (k.endsWith(":miss")) mem.delete(k);
  const st = storage();
  if (!st) return;
  const all = await st.get(null);
  const doomed = Object.keys(all).filter((k) => k.endsWith(":miss"));
  if (doomed.length) await st.remove(doomed);
}
