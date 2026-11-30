import { describe, expect, it } from "vitest";
import { computeMetrics, median, rate, type MetricRow } from "@/lib/metrics";

const h = (n: number) => n * 3_600_000;
const t0 = new Date("2026-01-01T00:00:00Z");
const row = (stage: MetricRow["stage"], inviteAfterH: number | null): MetricRow => ({
  stage,
  createdAt: t0,
  invitedAt: inviteAfterH == null ? null : new Date(t0.getTime() + h(inviteAfterH)),
});

describe("median / rate", () => {
  it("median handles empty, odd and even", () => {
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
  });
  it("rate is null on zero denominator", () => {
    expect(rate(1, 0)).toBeNull();
    expect(rate(1, 4)).toBe(0.25);
  });
});

describe("computeMetrics", () => {
  it("returns nulls for an empty set", () => {
    const m = computeMetrics([]);
    expect(m).toMatchObject({ total: 0, medianUploadToInviteHours: null, bookingRate: null, showUpRate: null });
  });

  it("computes counts, median, booking and show-up rates", () => {
    const m = computeMetrics([
      row("UPLOADED", null),
      row("INVITED", 2),
      row("EXPIRED", 4),
      row("SCHEDULED", 6),
      row("ATTENDED", 8),
      row("NO_SHOW", 10),
      row("REJECTED", null),
    ]);
    expect(m.total).toBe(7);
    expect(m.stageCounts).toMatchObject({ UPLOADED: 1, INVITED: 1, ATTENDED: 1, NO_SHOW: 1 });
    expect(m.medianUploadToInviteHours).toBe(6); // 2,4,6,8,10
    expect(m.bookingRate).toBeCloseTo(3 / 5); // scheduled-or-later 3 / invited-or-later 5
    expect(m.showUpRate).toBe(0.5);
    expect(m.attended).toBe(1);
    expect(m.noShow).toBe(1);
  });
});
