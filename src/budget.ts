import fs from "node:fs";
import path from "node:path";

export interface LedgerCall {
  at: string;
  path: string;
  status: number | "error";
  note?: string;
}
interface Ledger {
  /** Keyed by billing-cycle start date (YYYY-MM-DD). */
  cycles: Record<string, { count: number; calls: LedgerCall[] }>;
}

export const FREE_TIER_MONTHLY = 50;

/** Start date (YYYY-MM-DD, UTC date parts of the given zone-less date) of the billing cycle containing `now`. */
export function cycleStart(now: Date, billingDay = 1): string {
  const y = now.getFullYear();
  const m = now.getMonth();
  const d = now.getDate();
  const start = d >= billingDay ? new Date(y, m, billingDay) : new Date(y, m - 1, billingDay);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`;
}

export class BudgetExceeded extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "BudgetExceeded";
  }
}

/**
 * Local ledger of RentCast requests this billing cycle. Overage on any plan is billed per request ($0.20 on the free
 * plan), so the client refuses to send a request that would pass `limit`. RentCast's dashboard is the source of truth;
 * use `budget set <n>` to sync this ledger to it.
 */
export class RequestBudget {
  private ledger: Ledger = { cycles: {} };
  constructor(
    private file: string | undefined,
    readonly limit = FREE_TIER_MONTHLY,
    private billingDay = 1,
    private clock: () => Date = () => new Date(),
  ) {
    if (file && fs.existsSync(file)) this.ledger = JSON.parse(fs.readFileSync(file, "utf8"));
  }

  get cycle(): string {
    return cycleStart(this.clock(), this.billingDay);
  }
  get used(): number {
    return this.ledger.cycles[this.cycle]?.count ?? 0;
  }
  get remaining(): number {
    return Math.max(0, this.limit - this.used);
  }
  canSpend(n = 1): boolean {
    return this.used + n <= this.limit;
  }
  /** Call BEFORE sending. Throws BudgetExceeded rather than allow an overage. */
  reserve(call: Omit<LedgerCall, "at">): void {
    if (!this.canSpend(1)) {
      throw new BudgetExceeded(`RentCast request budget exhausted: ${this.used}/${this.limit} used this cycle (started ${this.cycle}).`);
    }
    const c = (this.ledger.cycles[this.cycle] ??= { count: 0, calls: [] });
    c.count++;
    c.calls.push({ ...call, at: this.clock().toISOString() });
    this.save();
  }
  /** Record the HTTP status of the most recent request. */
  settle(status: number | "error", note?: string): void {
    const calls = this.ledger.cycles[this.cycle]?.calls;
    const last = calls?.[calls.length - 1];
    if (last) {
      last.status = status;
      if (note) last.note = note;
      this.save();
    }
  }
  setUsed(n: number): void {
    const c = (this.ledger.cycles[this.cycle] ??= { count: 0, calls: [] });
    c.count = n;
    this.save();
  }
  private save(): void {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.ledger, null, 1));
  }
}
