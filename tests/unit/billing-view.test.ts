import { describe, expect, it } from "vitest";
import type { BillingDTO, QuotaDTO } from "@/lib/dto";
import {
  bannerFor,
  canCancel,
  canUpgrade,
  cancelPrompt,
  formatTokens,
  meterView,
  operationRows,
  parseQuotaDetails,
  planStatusLine,
  quotaNoticeView,
  resetText,
  resumesLeftText,
} from "@/components/billing-view";

const fmt = (iso: string | null) => `<${iso}>`;

function quota(over: Partial<QuotaDTO> = {}): QuotaDTO {
  return {
    tier: "FREE",
    limit: 100_000,
    used: 0,
    reserved: 0,
    remaining: 100_000,
    periodStart: "2026-12-01T00:00:00.000Z",
    periodEnd: "2027-01-01T00:00:00.000Z",
    ...over,
  };
}

function billing(over: Partial<BillingDTO> = {}): BillingDTO {
  return { quota: quota(), subscription: null, usageByOperation: {}, payments: [], checkoutEnabled: true, ...over };
}

function pro(status: NonNullable<BillingDTO["subscription"]>["status"], cancelAtPeriodEnd = false, tier: "PRO" | "FREE" = "PRO"): BillingDTO {
  return billing({
    quota: quota({ tier, limit: 1_000_000 }),
    subscription: { status, currentEnd: "2027-01-05T00:00:00.000Z", cancelAtPeriodEnd },
  });
}

describe("planStatusLine", () => {
  it("Free with no subscription", () => {
    expect(planStatusLine(billing(), fmt)).toEqual({ text: "You are on the Free plan.", tone: "neutral" });
  });
  it("active renews on the period end", () => {
    const s = planStatusLine(pro("ACTIVE"), fmt);
    expect(s.text).toBe("Renews on <2027-01-05T00:00:00.000Z>.");
    expect(s.tone).toBe("good");
  });
  it("cancelAtPeriodEnd says Pro stays active", () => {
    expect(planStatusLine(pro("ACTIVE", true), fmt).text).toBe("Cancelled. Pro stays active until <2027-01-05T00:00:00.000Z>.");
  });
  it("cancelled but still paid keeps Pro; cancelled and lapsed is Free", () => {
    expect(planStatusLine(pro("CANCELLED"), fmt).text).toContain("Pro stays active until");
    expect(planStatusLine(pro("CANCELLED", false, "FREE"), fmt).text).toContain("has ended");
  });
  it("pending retries, halted has ended", () => {
    expect(planStatusLine(pro("PENDING"), fmt)).toMatchObject({ tone: "warn" });
    expect(planStatusLine(pro("PENDING"), fmt).text).toContain("Razorpay is retrying it");
    expect(planStatusLine(pro("HALTED", false, "FREE"), fmt)).toMatchObject({ tone: "bad" });
  });
});

describe("after the paid cycle has ended", () => {
  const now = new Date("2027-01-10T00:00:00Z"); // currentEnd in pro() is 5 Jan

  it("does not promise Pro once the grace period is over", () => {
    for (const text of [planStatusLine(pro("PENDING", false, "FREE"), fmt).text, bannerFor(pro("PENDING", false, "FREE"))!.text]) {
      expect(text).toContain("Free limits");
      expect(text).not.toContain("stays active");
    }
    expect(planStatusLine(pro("ACTIVE", false, "FREE"), fmt).text).not.toContain("Renews on");
  });
  it("only promises paid time that is still ahead when cancelling", () => {
    expect(cancelPrompt(pro("ACTIVE"), fmt, new Date("2026-12-13T00:00:00Z"))).toContain("stays active until <2027-01-05");
    expect(cancelPrompt(pro("PENDING"), fmt, now)).toContain("Pro ends now");
    expect(cancelPrompt(pro("HALTED", false, "FREE"), fmt, now)).not.toContain("Pro");
  });
  it("ties the reset to the renewal instead of a past date", () => {
    expect(resetText(quota(), fmt, new Date("2026-12-13T00:00:00Z"))).toBe("Resets on <2027-01-01T00:00:00.000Z>.");
    expect(resetText(quota(), fmt, now)).toBe("Resets when your renewal payment goes through.");
  });
});

describe("upgrade and cancel rules", () => {
  it("offers upgrade for Free, CREATED and terminal subscriptions only", () => {
    expect(canUpgrade(billing())).toBe(true);
    expect(canUpgrade(pro("CREATED", false, "FREE"))).toBe(true);
    expect(canUpgrade(pro("EXPIRED", false, "FREE"))).toBe(true);
    expect(canUpgrade(pro("ACTIVE"))).toBe(false);
    expect(canUpgrade(pro("HALTED", false, "FREE"))).toBe(false);
  });
  it("offers cancel for a live subscription not already ending", () => {
    expect(canCancel(billing())).toBe(false);
    expect(canCancel(pro("ACTIVE"))).toBe(true);
    expect(canCancel(pro("ACTIVE", true))).toBe(false);
    expect(canCancel(pro("CANCELLED"))).toBe(false);
    expect(canCancel(pro("HALTED", false, "FREE"))).toBe(true);
  });
});

describe("meterView", () => {
  it("formats Indian digit grouping", () => {
    expect(formatTokens(123456)).toBe("1,23,456");
    expect(meterView(quota({ used: 123456 })).summary).toBe("1,23,456 of 1,00,000 tokens used");
  });
  it("levels: ok below 80%, warn from 80%, full at 100%", () => {
    expect(meterView(quota({ used: 79_999 })).level).toBe("ok");
    expect(meterView(quota({ used: 80_000 })).level).toBe("warn");
    expect(meterView(quota({ used: 50_000, reserved: 30_000 })).level).toBe("warn");
    expect(meterView(quota({ used: 100_000 })).level).toBe("full");
    expect(meterView(quota({ used: 100_000 })).levelText).toBe("Limit reached");
    expect(meterView(quota({ used: 10 })).levelText).toBeNull();
  });
  it("clamps widths when over the limit", () => {
    const m = meterView(quota({ used: 123_456, reserved: 20_000 }));
    expect(m.usedPct).toBe(100);
    expect(m.reservedPct).toBe(0);
    expect(m.totalPct).toBe(100);
    expect(m.valueNow).toBe(100_000);
    expect(m.resumesLeft).toBe(0);
  });
  it("splits used and reserved and counts resumes", () => {
    const m = meterView(quota({ used: 40_000, reserved: 20_000 }));
    expect(m.usedPct).toBe(40);
    expect(m.reservedPct).toBe(20);
    expect(m.reservedText).toBe("20,000 in progress");
    expect(m.resumesLeft).toBe(2); // 40_000 / 20_000
    expect(meterView(quota({ used: 85_000 })).resumesLeft).toBe(0);
  });
  it("copes with a zero limit", () => {
    const m = meterView(quota({ limit: 0, used: 0 }));
    expect(m.totalPct).toBe(0);
    expect(m.level).toBe("ok");
  });
  it("describes resumes left", () => {
    expect(resumesLeftText(0)).toContain("Not enough");
    expect(resumesLeftText(1)).toBe("Room for about 1 more resume.");
    expect(resumesLeftText(5)).toBe("Room for about 5 more resumes.");
  });
});

describe("operationRows", () => {
  it("labels, orders and drops zero rows", () => {
    expect(operationRows({ EMBED: 5, PARSE: 100, DRAFT: 0 })).toEqual([
      { op: "PARSE", label: "Reading resumes", tokens: 100 },
      { op: "EMBED", label: "Matching", tokens: 5 },
    ]);
  });
});

describe("bannerFor", () => {
  it("only shows for PENDING and HALTED", () => {
    expect(bannerFor(undefined)).toBeNull();
    expect(bannerFor(billing())).toBeNull();
    expect(bannerFor(pro("ACTIVE"))).toBeNull();
    expect(bannerFor(pro("PENDING"))?.text).toContain("We could not collect your last payment. Razorpay is retrying it");
    expect(bannerFor(pro("HALTED", false, "FREE"))?.kind).toBe("HALTED");
  });
});

describe("quota notice", () => {
  const details = (tier: "FREE" | "PRO", resumesAllowed: number) => ({ quota: quota({ tier }), needed: 60_000, resumesAllowed });
  it("Free gets the upgrade link, Pro gets view usage", () => {
    expect(quotaNoticeView(details("FREE", 0)).action.label).toBe("Upgrade to Pro");
    expect(quotaNoticeView(details("PRO", 0)).action.label).toBe("View usage");
  });
  it("mentions how many resumes fit only when above zero", () => {
    expect(quotaNoticeView(details("FREE", 0)).fitText).toBeNull();
    expect(quotaNoticeView(details("FREE", 1)).fitText).toBe("You have room for 1 resume right now.");
    expect(quotaNoticeView(details("FREE", 3)).fitText).toBe("You have room for 3 resumes right now.");
  });
  it("tolerates missing or malformed details", () => {
    expect(parseQuotaDetails(undefined)).toBeNull();
    expect(parseQuotaDetails({ quota: { tier: "GOLD" } })).toBeNull();
    expect(quotaNoticeView(null).action.label).toBe("Upgrade to Pro");
  });
});
