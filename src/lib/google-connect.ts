/**
 * Client-safe helpers for linking a recruiter's Google Calendar through Clerk. Clerk stores the
 * tokens; we only ask for the scopes that scheduling needs.
 */
const SCOPE = "https://www.googleapis.com/auth/";

/** Requested together: events books the interview, freebusy finds open slots. */
export const CALENDAR_SCOPES = [`${SCOPE}calendar.events`, `${SCOPE}calendar.freebusy`];

/** Google lets people untick single permissions, so both must be granted. Full calendar access covers both. */
export function hasCalendarScopes(granted: string[]): boolean {
  return granted.includes(`${SCOPE}calendar`) || CALENDAR_SCOPES.every((s) => granted.includes(s));
}

type ConnectParams = { additionalScopes: string[]; redirectUrl: string; oidcPrompt: string };
type ConnectResult = { verification: { externalVerificationRedirectURL: URL | null } | null };

/** The parts of Clerk's UserResource used here. */
export type GoogleConnectUser = {
  verifiedExternalAccounts: { provider: string; reauthorize: (p: ConnectParams) => Promise<ConnectResult> }[];
  createExternalAccount: (p: ConnectParams & { strategy: "oauth_google" }) => Promise<ConnectResult>;
};

/** Starts the Google consent flow and returns the URL to send the recruiter to. */
export async function startGoogleConnect(user: GoogleConnectUser, redirectUrl: string): Promise<string> {
  // Always show the consent screen, so a permission that was unticked before can be granted now.
  const params: ConnectParams = { additionalScopes: CALENDAR_SCOPES, redirectUrl, oidcPrompt: "consent" };
  // An account that is already linked has to be reauthorized; linking it a second time fails.
  const linked = user.verifiedExternalAccounts.find((a) => a.provider === "google");
  const account = linked
    ? await linked.reauthorize(params)
    : await user.createExternalAccount({ strategy: "oauth_google", ...params });
  const url = account.verification?.externalVerificationRedirectURL;
  if (!url) throw new Error("Clerk did not return a Google sign-in link");
  return url.href;
}
