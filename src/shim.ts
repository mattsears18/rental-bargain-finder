import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The Bargain Finder engine runs in a Chrome service worker. In Node it needs two small stand-ins, installed here
 * without touching the engine:
 *  - chrome.storage.local, which the engine uses as its land-check cache (7-30 day TTLs). We back it with a JSON file,
 *    so a rerun reuses every flood / soil / slope / parcel / census lookup that is still fresh.
 *  - fetch() of file: URLs, which the engine uses to load its bundled data (Fayette sales, FHFA HPI).
 */
type Row = { exp: number; value: unknown };

export class FileStorage {
  private data: Record<string, Row> = {};
  private dirty = false;
  constructor(private file: string) {
    if (fs.existsSync(file)) {
      try {
        this.data = JSON.parse(fs.readFileSync(file, "utf8"));
      } catch {
        this.data = {};
      }
    }
    const now = Date.now();
    for (const [k, v] of Object.entries(this.data)) if (!v || (v as Row).exp < now) delete this.data[k];
  }
  get size(): number {
    return Object.keys(this.data).length;
  }
  async get(keys: string | string[] | null): Promise<Record<string, Row>> {
    if (keys == null) return { ...this.data };
    const list = Array.isArray(keys) ? keys : [keys];
    const out: Record<string, Row> = {};
    for (const k of list) if (k in this.data) out[k] = this.data[k];
    return out;
  }
  async set(items: Record<string, Row>): Promise<void> {
    Object.assign(this.data, items);
    this.dirty = true;
  }
  async remove(keys: string | string[]): Promise<void> {
    for (const k of Array.isArray(keys) ? keys : [keys]) delete this.data[k];
    this.dirty = true;
  }
  flush(): void {
    if (!this.dirty) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data));
    fs.renameSync(tmp, this.file);
    this.dirty = false;
  }
}

let installed: FileStorage | undefined;

export function installNodeShims(cacheFile: string): FileStorage {
  if (installed) return installed;
  const storage = new FileStorage(cacheFile);
  (globalThis as unknown as { chrome: unknown }).chrome = { storage: { local: storage } };
  const realFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
    if (href.startsWith("file:")) {
      const buf = fs.readFileSync(fileURLToPath(href));
      return new Response(buf, { status: 200, headers: { "content-type": "application/json" } });
    }
    return realFetch(input as RequestInfo, init);
  }) as typeof fetch;
  installed = storage;
  return storage;
}
