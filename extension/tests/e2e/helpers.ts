import { chromium, type BrowserContext, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "fs";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";

export const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
export const ext = resolve(root, "packaged");
export const shots = join(root, "screenshots-qa");
mkdirSync(shots, { recursive: true });

export async function launch(): Promise<{ context: BrowserContext; extensionId: string }> {
  const context = await chromium.launchPersistentContext("", {
    // Playwright Chromium (the box's managed Google Chrome blocks unpacked extensions); headed under xvfb because
    // extensions do not load in the headless shell.
    headless: false,
    ignoreDefaultArgs: ["--disable-extensions"],
    viewport: { width: 1280, height: 900 },
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, "--no-sandbox", "--disable-gpu"],
  });
  let sw = context.serviceWorkers()[0];
  if (!sw) {
    const wake = await context.newPage();
    await wake.goto("chrome://extensions", { waitUntil: "domcontentloaded" }).catch(() => undefined);
    sw = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker", { timeout: 30_000 }));
    await wake.close().catch(() => undefined);
  }
  return { context, extensionId: new URL(sw.url()).host };
}

export interface BadgeStats {
  cards: number;
  badges: number;
  scored: number;
  pending: number;
  nodata: number;
  provisional: number;
  texts: string[];
  challenge: boolean;
}

export async function badgeStats(page: Page): Promise<BadgeStats> {
  return page.evaluate(() => {
    const cards = document.querySelectorAll("article[id^='zpid_'], article[data-testid='property-card']");
    const badges = [...document.querySelectorAll(".bf-badge")];
    const scored = badges.filter((b) => (b as HTMLElement).dataset.state === "scored");
    const nodata = badges.filter((b) => (b as HTMLElement).dataset.state === "nodata");
    return {
      cards: cards.length,
      badges: badges.length,
      scored: scored.length,
      pending: badges.length - scored.length - nodata.length,
      nodata: nodata.length,
      provisional: badges.filter((b) => (b as HTMLElement).dataset.final === "0").length,
      texts: scored.map((b) => b.textContent ?? ""),
      challenge: !!document.querySelector("#px-captcha, [id*='px-captcha']") || /Press\s*&\s*Hold/i.test(document.body?.textContent ?? ""),
    };
  });
}

export function writeJson(name: string, data: unknown) {
  writeFileSync(join(shots, name), JSON.stringify(data, null, 2));
}

export async function panelState(panel: Page) {
  return panel.evaluate(() => ({
    ring: document.getElementById("ring")?.textContent ?? "",
    address: document.getElementById("address")?.textContent ?? "",
    confidence: document.getElementById("confidence")?.textContent ?? "",
    price: document.getElementById("price-dl")?.textContent ?? "",
    land: document.getElementById("land-dl")?.textContent ?? "",
    landNote: document.getElementById("land-note")?.textContent ?? "",
    mapCount: document.getElementById("map-count")?.textContent ?? "",
    pins: document.querySelectorAll(".leaflet-interactive").length,
    resultsStatus: document.getElementById("results-status")?.textContent ?? "",
    progress: document.getElementById("progress-text")?.textContent ?? "",
    topRows: document.querySelectorAll("#top-rows .trow").length,
    topSummary: document.getElementById("top-summary")?.textContent ?? "",
    progressHidden: (document.getElementById("progress") as HTMLElement | null)?.hidden ?? true,
  }));
}
