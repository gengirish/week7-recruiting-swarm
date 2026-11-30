import { describe, expect, it } from "vitest";
import { toVectorLiteral } from "@/lib/vector";

describe("toVectorLiteral", () => {
  it("formats a 1024-dim vector", () => {
    const v = new Array(1024).fill(0.5);
    const s = toVectorLiteral(v);
    expect(s.startsWith("[0.5,0.5")).toBe(true);
    expect(s.endsWith("]")).toBe(true);
    expect(s.split(",")).toHaveLength(1024);
  });
  it("rejects wrong length", () => {
    expect(() => toVectorLiteral([1, 2, 3])).toThrow(/1024/);
  });
  it("rejects non-finite values", () => {
    const v = new Array(1024).fill(0);
    v[5] = NaN;
    expect(() => toVectorLiteral(v)).toThrow(/finite/);
    v[5] = Infinity;
    expect(() => toVectorLiteral(v)).toThrow(/finite/);
  });
});
