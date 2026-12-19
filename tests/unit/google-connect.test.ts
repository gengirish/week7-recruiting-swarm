import { describe, expect, it, vi } from "vitest";
import { CALENDAR_SCOPES, hasCalendarScopes, startGoogleConnect } from "@/lib/google-connect";

const BACK = "http://localhost:3000/dashboard/settings";
const result = (url: string | null) => ({ verification: { externalVerificationRedirectURL: url ? new URL(url) : null } });
const params = { additionalScopes: CALENDAR_SCOPES, redirectUrl: BACK, oidcPrompt: "consent" };

describe("hasCalendarScopes", () => {
  it("needs both scopes", () => {
    expect(hasCalendarScopes(["email", ...CALENDAR_SCOPES])).toBe(true);
    for (const s of CALENDAR_SCOPES) expect(hasCalendarScopes(["email", s])).toBe(false);
    expect(hasCalendarScopes([])).toBe(false);
  });

  it("accepts full calendar access", () => {
    expect(hasCalendarScopes(["https://www.googleapis.com/auth/calendar"])).toBe(true);
  });
});

describe("startGoogleConnect", () => {
  it("links Google with both scopes when no account is linked", async () => {
    const createExternalAccount = vi.fn().mockResolvedValue(result("https://accounts.google.com/new"));
    const url = await startGoogleConnect({ verifiedExternalAccounts: [], createExternalAccount }, BACK);
    expect(url).toBe("https://accounts.google.com/new");
    expect(createExternalAccount).toHaveBeenCalledWith({ strategy: "oauth_google", ...params });
  });

  it("reauthorizes the linked Google account instead of linking it twice", async () => {
    const createExternalAccount = vi.fn();
    const other = vi.fn();
    const reauthorize = vi.fn().mockResolvedValue(result("https://accounts.google.com/again"));
    const verifiedExternalAccounts = [
      { provider: "github", reauthorize: other },
      { provider: "google", reauthorize },
    ];
    const url = await startGoogleConnect({ verifiedExternalAccounts, createExternalAccount }, BACK);
    expect(url).toBe("https://accounts.google.com/again");
    expect(reauthorize).toHaveBeenCalledWith(params);
    expect(createExternalAccount).not.toHaveBeenCalled();
    expect(other).not.toHaveBeenCalled();
  });

  it("fails when Clerk gives no sign-in link", async () => {
    const createExternalAccount = vi.fn().mockResolvedValue(result(null));
    await expect(startGoogleConnect({ verifiedExternalAccounts: [], createExternalAccount }, BACK)).rejects.toThrow(/sign-in link/);
  });
});
