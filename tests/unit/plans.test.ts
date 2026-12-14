import { describe, expect, it } from "vitest";
import { PAYMENT_GRACE_MS, PLANS, formatPaise, resolveEntitlement, type SubscriptionState } from "@/lib/plans";

const now = new Date("2026-12-13T10:00:00Z");
const DAY = 86_400_000;
const sub = (status: SubscriptionState["status"], startDays: number, endDays: number): SubscriptionState => ({
  status,
  currentStart: new Date(now.getTime() + startDays * DAY),
  currentEnd: new Date(now.getTime() + endDays * DAY),
});
const tier = (...s: SubscriptionState[]) => resolveEntitlement(s, now).tier;

describe("plans", () => {
  it("keeps prices in whole paise", () => {
    for (const p of Object.values(PLANS)) expect(Number.isInteger(p.amountPaise)).toBe(true);
    expect(PLANS.PRO.amountPaise).toBe(99_900);
  });

  it("formats paise as rupees", () => {
    expect(formatPaise(99_900)).toBe("₹999");
    expect(formatPaise(99_950)).toBe("₹999.50");
    expect(formatPaise(0)).toBe("₹0");
  });
});

describe("resolveEntitlement", () => {
  it("defaults to Free on the UTC calendar month", () => {
    const e = resolveEntitlement([], now);
    expect(e.tier).toBe("FREE");
    expect(e.periodStart.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(e.periodEnd.toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });

  it("uses the billing cycle as the Pro period", () => {
    const s = sub("ACTIVE", -10, 20);
    expect(resolveEntitlement([s], now)).toEqual({
      tier: "PRO",
      periodStart: s.currentStart,
      periodEnd: s.currentEnd,
      subscription: s,
    });
  });

  it("gives active and pending a grace window after the cycle ends, then drops to Free", () => {
    const graceDays = PAYMENT_GRACE_MS / DAY;
    for (const status of ["ACTIVE", "PENDING"] as const) {
      expect(tier(sub(status, -32, -1))).toBe("PRO");
      expect(tier(sub(status, -40, -graceDays))).toBe("FREE");
    }
  });

  it("honours paid time after cancelling, without grace", () => {
    expect(tier(sub("CANCELLED", -10, 20))).toBe("PRO");
    expect(tier(sub("CANCELLED", -31, 0))).toBe("FREE");
  });

  it.each(["CREATED", "AUTHENTICATED", "HALTED", "PAUSED", "EXPIRED"] as const)("gives %s no Pro access", (status) => {
    expect(tier(sub(status, -10, 20))).toBe("FREE");
  });

  it("ignores an active subscription that has no cycle yet", () => {
    expect(tier({ status: "ACTIVE", currentStart: null, currentEnd: null })).toBe("FREE");
  });

  it("prefers the newest cycle when an old cancelled one is still paid up", () => {
    const old = sub("CANCELLED", -20, 10);
    const fresh = sub("ACTIVE", -1, 29);
    expect(resolveEntitlement([old, fresh], now).subscription).toBe(fresh);
  });
});
