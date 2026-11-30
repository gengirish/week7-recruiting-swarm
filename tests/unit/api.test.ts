import { afterEach, describe, expect, it, vi } from "vitest";
import { fail, ok, withErrors } from "@/lib/api";
import { ERROR_STATUS, type ErrorCode } from "@/lib/api-response";
import { ApiError, unwrap } from "@/components/fetcher";

afterEach(() => vi.restoreAllMocks());

describe("fail()", () => {
  it.each(Object.entries(ERROR_STATUS) as [ErrorCode, number][])("%s -> %i", async (code, status) => {
    const res = fail(code, "msg");
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ success: false, error: "msg", code });
  });

  it("passes details through and honours a status override", async () => {
    const res = fail("VALIDATION_FAILED", "bad", { details: [{ path: ["title"] }], status: 422 });
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ success: false, error: "bad", code: "VALIDATION_FAILED", details: [{ path: ["title"] }] });
  });
});

describe("withErrors()", () => {
  it("passes a normal response through", async () => {
    const handler = withErrors(async () => ok({ a: 1 }, 201));
    const res = await handler();
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ success: true, data: { a: 1 } });
  });

  it("turns a throw into 500 INTERNAL without leaking the message, and logs it", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const handler = withErrors(async (_req: Request) => {
      throw new Error("db password is hunter2");
    });
    const res = await handler(new Request("http://localhost/api/jobs"));
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({ success: false, error: "Something went wrong", code: "INTERNAL" });
    expect(JSON.stringify(body)).not.toContain("hunter2");
    expect(spy).toHaveBeenCalledOnce();
    expect(String(spy.mock.calls[0][0])).toContain("http://localhost/api/jobs");
  });
});

describe("unwrap()", () => {
  it("returns data on success", async () => {
    await expect(unwrap(Response.json({ success: true, data: 7 }))).resolves.toBe(7);
  });

  it("throws ApiError with code, status and details from the envelope", async () => {
    const res = Response.json(
      { success: false, error: "taken", code: "ALREADY_BOOKED", details: { booked: { start: "a", end: "b" } } },
      { status: 409 },
    );
    const err = await unwrap(res).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ message: "taken", code: "ALREADY_BOOKED", status: 409, details: { booked: { start: "a", end: "b" } } });
  });

  it("throws INTERNAL for a non-JSON body", async () => {
    const err = await unwrap(new Response("<html>oops</html>", { status: 502 })).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "INTERNAL", status: 502, message: "Request failed (502)" });
  });
});
