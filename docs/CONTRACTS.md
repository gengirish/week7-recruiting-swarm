# Module contracts

Every module is built against these signatures. Code against them even when the other module is not written yet. If a contract has to change, note the change in your report. Do not edit another owner's file.

Shared files are already written and read-only for builders: `src/lib/types.ts`, `src/lib/dto.ts`, `src/lib/stages.ts`, `src/lib/env.ts`, `src/lib/log.ts`, `src/lib/auth.ts`, `src/lib/api.ts`, `src/lib/prisma.ts`, `prisma/schema.prisma`.

## Global rules
- **Never throw at import time.** Every external client checks its `isXConfigured()` guard from `src/lib/env.ts`.
- **Fixture mode.** When `FIXTURE_MODE=1`, or when the key is missing, each client returns deterministic canned data. Local runs, unit tests and Playwright then work with no secrets. The only exception is the DB: Prisma needs a real Postgres.
- **Side effects** (email, calendar, blob) are best-effort and logged with `logEvent` / `logError`.
- **Status changes are idempotent.** Re-read the row and short-circuit when it is already in the target state. Use `isAtOrPast()` from `stages.ts`.
- **Dates crossing a workflow boundary are ISO strings.** Never pass `Date` objects through steps or hooks.
- **API responses** use `ok()` / `fail()` from `src/lib/api.ts`, which give the `ApiResponse<T>` envelope: `{ success: true, data }` or `{ success: false, error, code, details? }`.
  - `fail(code: ErrorCode, message: string, opts?: { status?, details? })`. The status comes from `ERROR_STATUS[code]` in `src/lib/api-response.ts` unless overridden. `message` is shown to users; `code` is what clients branch on.
  - Every exported route handler is wrapped in `withErrors(...)`, which logs an unexpected throw and returns `500 INTERNAL` with a generic message.
  - On the client, `fetcher` / `send` / `sendForm` throw `ApiError` (`message`, `code`, `status`, `details`).

  | Code | Status | When |
  |---|---|---|
  | `UNAUTHORIZED` | 401 | No recruiter session |
  | `NOT_FOUND` | 404 | Missing, or owned by another recruiter |
  | `VALIDATION_FAILED` | 400 | Bad JSON / body / form. Zod failures put the issues in `details` |
  | `INVALID_FILE` | 400 | No files, too many, not a PDF, empty |
  | `FILE_TOO_LARGE` | 413 | Over 10 MB |
  | `INVALID_STAGE` | 409 | Action not allowed from the application's current stage |
  | `CONFLICT` | 409 | A concurrent request changed the row first |
  | `WORKFLOW_NOT_WAITING` | 409 | The workflow hook is gone (already resumed, or the window closed) |
  | `ALREADY_BOOKED` | 409 | Interview already booked. `details.booked` is the slot |
  | `SLOT_TAKEN` | 409 | Calendar shows the slot is busy now |
  | `CALENDAR_UNAVAILABLE` | 503 | The recruiter's calendar could not be read, so the slot was not confirmed |
  | `SLOT_NOT_OFFERED` | 400 | Slot is not one of the offered slots |
  | `LINK_EXPIRED` | 410 | Booking link expired or cancelled |
  | `QUOTA_EXCEEDED` | 402 | The request needs more tokens than the plan has left. `details` is `QuotaErrorDetails` |
  | `ALREADY_SUBSCRIBED` | 409 | Checkout while a live subscription exists |
  | `NO_SUBSCRIPTION` | 404 | Cancel or verify without a matching subscription |
  | `PAYMENT_PROVIDER_ERROR` | 502 | Razorpay rejected or failed a request |
  | `INVALID_SIGNATURE` | 401 | Webhook signature missing, stale or invalid |
  | `NOT_CONFIGURED` | 503 | Webhook key not configured |
  | `WORKFLOW_START_FAILED` | 500 | `start()` of the workflow run failed |
  | `INTERNAL` | 500 | Unexpected error (from `withErrors`) |
- **Imports** use the `@/` alias (maps to `src/`). Use TypeScript strict mode, and never use `any` without a comment.

## A. AI libs (owner: builder-ai)
`src/lib/anthropic.ts`
- `export const CLAUDE_MODEL = "claude-sonnet-5-5"`
- `export function getAnthropic(): Anthropic | null`. Returns null when `!isAnthropicConfigured()`.

`src/lib/extract.ts`
- `export async function extractProfile(pdf: Uint8Array, opts?: { filenameHint?: string; trace?: ParseTraceRecorder }): Promise<CandidateProfile>`
  - **Real mode:** the PDF goes in as a base64 `document` block. A call to the `record_profile` tool uses `tool_choice: {type:"auto"}` plus a system prompt that names the tool, because `claude-sonnet-5-5` returns a 400 for a forced `tool_choice` (`tool` or `any`). The tool uses an `input_schema` built from `CandidateProfileSchema` (`z.toJSONSchema`). The output is re-validated with zod. One retry is allowed on a validation failure; after that it throws `ExtractionError`. Skill names are normalised in the prompt and again in code with `normalizeSkill`.
  - **Fixture mode:** if `fixtures/profiles/<basename of filenameHint without extension>.json` exists, return it (validated). Otherwise return a generic profile whose name is derived from the filename.
  - **Trace:** when `trace` is passed, every step is recorded on it, including when extraction throws. Reasoning comes from `thinking: {type: "adaptive", display: "summarized"}`; never prompt the model to write out its reasoning, which can trigger a refusal.
- `export function normalizeSkill(s: string): string` is a canonical alias map ("JS"→"JavaScript", "TS"→"TypeScript", "k8s"→"Kubernetes", "Postgres"/"PostgreSQL"→"PostgreSQL", "ReactJS"/"React.js"→"React", "Node"/"NodeJS"→"Node.js", "GCP"→"Google Cloud", …). It trims, title-cases unknown skills, and leaves known ones canonical.
- `export class ExtractionError extends Error`

`src/lib/parse-trace.ts` (pure)
- `export function createParseTrace(): ParseTraceRecorder` collects `ParseTraceStep`s in four lanes: `pipeline`, `claude`, `validation`, `skills`. `parseResume` stores `build()` in `Candidate.parseTrace`, on success and on failure. A re-parse overwrites it.

`src/lib/embedding-text.ts`
- `export function profileToEmbeddingText(p: CandidateProfile): string`
- `export function jobToEmbeddingText(j: { title: string; description: string; requiredSkills: string[]; minYears: number }): string`

`src/lib/voyage.ts`
- `export const EMBEDDING_DIM = 1024`
- `export const VOYAGE_MODEL = "voyage-3.5"`, `export const OFFLINE_EMBEDDING_MODEL = "offline-hash-v1"`
- `export function currentEmbeddingModel(): string` returns the model `embed()` would use right now.
- `export async function embed(texts: string[], inputType: "document" | "query"): Promise<number[][]>`
  - **Real mode:** `fetch` POST to `https://api.voyageai.com/v1/embeddings` with `{ model: "voyage-3.5", input, input_type, output_dimension: 1024 }`.
  - **Fixture/unconfigured mode:** a deterministic hashed bag-of-words vector (1024 dims, L2-normalised, with lowercased word and skill tokens hashed into buckets). Similar texts then get a higher cosine, and offline ranking stays meaningful.

`src/lib/vector.ts` (raw SQL only, via `prisma.$executeRaw` / `$queryRaw`, with the vector cast as `${literal}::vector`)
- `export async function setEmbedding(table: "Job" | "Candidate", id: string, vec: number[], model: string): Promise<void>` writes the vector and `embeddingModel` together.
- `export async function embeddingModelOf(table: "Job" | "Candidate", id: string): Promise<string | null>` returns null when there is no embedding or its model is unknown (rows from before migration 0003). The pipeline re-embeds a job whose model is not the current one.
- `export async function hasEmbedding(table: "Job" | "Candidate", id: string): Promise<boolean>`
- `export async function cosineFit(applicationId: string): Promise<{ cosine: number; model: string } | null>` returns `1 - (c.embedding <=> j.embedding)`, or null if either side is missing or the two sides come from different or unknown models.
- `export async function rankCandidates(jobId: string, limit = 50): Promise<{ candidateId: string; cosine: number }[]>`
- `export function toVectorLiteral(vec: number[]): string` returns `"[0.1,0.2,...]"` and validates the length and finiteness.

`src/lib/scoring.ts` (pure)
- `export function computeScore(i: { cosine: number; candidateSkills: string[]; requiredSkills: string[]; yearsExperience: number | null; minYears: number; skillEvidence?: SkillEvidence[]; embeddingModel?: string | null }): ScoreBreakdown`
- `export function matchSkills(candidateSkills: string[], requiredSkills: string[]): { matched: string[]; missing: string[] }`
  - `semanticScore = clamp((cosine - 0.2) / 0.7, 0, 1) * 100`. This rescale maps the typical embedding cosine range (0.2–0.9) onto 0–100. Document it.
  - `skillCoverage` = the share of required skills matched after `normalizeSkill` on both sides, case-insensitive. A job with no required skills gets 100. Skills in `skillEvidence` count as matched in full.
  - `fitScore = round1(0.7*semanticScore + 0.3*skillCoverage)`.

`src/lib/skill-judge.ts`
- `export async function judgeSkills(i: { profile: CandidateProfile; missingSkills: string[] }): Promise<SkillEvidence[]>`
  - Claude looks for required skills that name matching missed. Code drops any answer whose quote is not in the profile text that was sent. Contact details are not sent.
  - Best-effort: returns `[]` without Claude or on any failure, and never throws.

`src/lib/outreach.ts`
- `export async function draftOutreach(i: { profile: CandidateProfile; job: { title: string; description: string }; score: ScoreBreakdown }): Promise<DraftEmail & { source: DraftSource }>`
  - Claude writes a subject and a 2–3 paragraph body. It cites 2–3 specific profile facts and the role title, invents nothing, stays under 150 words, and includes no links, slots or sign-off. The body is returned as simple `<p>` HTML.
  - **Fixture mode:** a deterministic template that uses the profile facts. The same template is the fallback when the Claude call fails or returns unusable output.
  - `source` is `"claude"` or `"template"`. The workflow stores it as `draftedBy`, and the approval preview shows a notice for template drafts.
- `export function textToHtml(text: string): string` escapes the text and splits it into `<p>` paragraphs on blank lines.
- `export function htmlToText(html: string): string` is the inverse, used by the editable textarea.
- `export function composeInviteHtml(i: { bodyHtml: string; slots: Slot[]; bookingUrl: string; timezone: string; recruiterName?: string }): string` appends the slot list (formatted in the timezone), a "Pick a time" button linking to `bookingUrl`, and a sign-off.
- `export function composeFollowupEmail(i: { candidateName: string; jobTitle: string; bookingUrl: string }): DraftEmail`
- `export function composeReminderEmail(i: { kind: "REMINDER_24H" | "REMINDER_1H"; candidateName: string; jobTitle: string; startsAt: string; timezone: string; meetUrl: string | null }): DraftEmail`

## B. Integrations (owner: builder-integrations)
`src/lib/agentmail.ts` (the only file that knows the email provider)
- `export async function deliver(i: { to: string; subject: string; html: string; idempotencyKey?: string }): Promise<{ messageId: string }>` sends from `AGENTMAIL_INBOX`. It throws on failure.
- `export async function parseEmailEvent(raw: string, headers: Headers): Promise<EmailEvent | null>` verifies the Svix signature (it throws when invalid) and translates the event. It returns null for events we do not track.

`src/lib/email.ts`
- `export async function sendEmail(i: { to: string; subject: string; html: string; idempotencyKey?: string }): Promise<{ status: "SENT" | "LOGGED" | "FAILED"; messageId: string | null; error?: string }>`. It never throws.
  - **Fixture:** it logs and returns `LOGGED`.
  - **Provider not set up (live mode):** it returns `FAILED` with the reason. The invite step turns that into a `FatalError`, so the application lands in FAILED instead of INVITED.
- `export async function sendOutreachEmail(emailId: string): Promise<{ status: EmailStatus; skipped: boolean; error?: string }>`. It loads the OutreachEmail with application → candidate.
  - If the status is already SENT/LOGGED/DELIVERED/OPENED, it returns `skipped: true`.
  - If the candidate has no email, it marks the row FAILED.
  - Otherwise it sends and updates the status, `providerMessageId` (database column `sendgridMessageId`) and `sentAt`.
  - The idempotency key comes from the email id and its content, so a retried step does not send twice.

`src/lib/slots.ts` (pure, no I/O)
- `export function findOpenSlotsFromBusy(i: { busy: BusyInterval[]; rangeStart: string; rangeEnd: string; durationMin: number; workingHours: WorkingHours; count?: number; now?: string; stepMin?: number }): Slot[]`
  - Defaults: `count` 3, `stepMin` 30. It only offers slots inside working hours in `workingHours.timezone`, on weekdays, and at least 2h after `now`.
  - A slot must not overlap any busy interval.
  - It prefers spreading slots across different days: the first free slot of each day, then fills in.
  - The timezone math uses `Intl.DateTimeFormat`, with no date library.

`src/lib/calendar.ts`
- `export async function getGoogleAccessToken(recruiterId: string): Promise<string | null>` calls `(await clerkClient()).users.getUserOauthAccessToken(recruiterId, "google")` and returns the first token, or null.
- `export async function getCalendarStatus(recruiterId: string): Promise<SettingsDTO["calendar"]>`
- `export async function getBusy(recruiterId: string, rangeStart: string, rangeEnd: string): Promise<BusyInterval[]>` uses `calendar.freebusy.query` on `primary`.
  - **No usable Google token:** it throws `CalendarNotConnectedError` (as does `createInterviewEvent`). Workflow steps turn that into a `FatalError`.
  - **Google reports an error for the calendar:** it throws, rather than treating the calendar as empty.
  - **Fixture/unconfigured:** a canned busy list (e.g. 12:00–13:00 daily lunch).
- `export async function findOpenSlots(recruiterId: string, i: { rangeStart: string; rangeEnd: string; durationMin: number; workingHours: WorkingHours; count?: number }): Promise<Slot[]>`
- `export async function isSlotStillFree(recruiterId: string, slot: Slot): Promise<boolean>`
- `export async function createInterviewEvent(i: { recruiterId: string; slot: Slot; summary: string; description: string; attendeeEmail: string; attendeeName: string; requestId: string }): Promise<{ eventId: string; meetUrl: string | null }>`
  - The event id is derived from `requestId`. It returns an existing event with that id, so a retried step never creates a second one.
  - Otherwise it re-checks `isSlotStillFree` and throws `SlotTakenError` if the time is busy. Workflow steps turn that into a `FatalError`.
  - It uses `conferenceData.createRequest` (hangoutsMeet, with `requestId` for idempotency), `conferenceDataVersion: 1` and `sendUpdates: "all"`.
  - **Fixture:** it returns `{ eventId: "fixture_evt_<requestId>", meetUrl: "https://meet.google.com/fix-ture-<n>" }`.

`src/app/api/email/events/route.ts` (public POST)
- It verifies and translates the event with `parseEmailEvent`. It returns 401 on a bad or stale signature, and 503 if `AGENTMAIL_WEBHOOK_SECRET` is unset.
- It maps delivered→DELIVERED, opened→OPENED and bounced/rejected→FAILED, matching on `providerMessageId`. Unknown messages are ignored, because the inbox may send other mail.
- A status is never downgraded (OPENED > DELIVERED > SENT). Each event is processed idempotently.

## C. Workflow + API (owner: builder-pipeline)
`src/lib/blob.ts`
- `export async function storeResume(name: string, bytes: Uint8Array): Promise<{ url: string }>`
  - **Blob configured:** `put("resumes/<cuid>-<name>", …, { access: "public" })`.
  - **Otherwise:** it writes to `.uploads/<id>-<name>` and returns `local:<id>-<name>`.
- `export async function loadResume(url: string): Promise<Uint8Array>` handles both `https:` and `local:`.
- `export function resumeHref(url: string): string` returns a browser URL: the Blob URL as-is, or `/api/resumes/<file>` for `local:`.

`src/workflows/candidate-pipeline.ts`
- `export async function candidatePipeline(applicationId: string)` with `"use workflow"`. It runs the 9 steps in IMPLEMENTATION_PLAN.md. Each `"use step"` re-reads the Application and short-circuits with `isAtOrPast`.
- Approval hook token: `approval:<applicationId>`, payload `ApprovalDecision`.
- Booking hook token: `booking:<bookingToken>`, payload `BookingChoice`. It is raced against `sleep("5d")`. On timeout it sends one FOLLOWUP and waits another `5d`, then marks the application EXPIRED.
- Reminders: sleep until T-24h → REMINDER_24H, then until T-1h → REMINDER_1H. A reminder is skipped if its time has already passed.
- `WORKFLOW_SLEEP_OVERRIDE` (e.g. `"1m"`), when set, replaces every durable sleep duration so reminders can be tested.
- On an unrecoverable step error the stage is set to FAILED with `failureReason`.

API routes. All except `/book` and `/api/book` and `/api/email` require `getRecruiterId()` and check that the recruiter owns the job.
- `GET /api/jobs` returns `JobSummary[]`. `POST /api/jobs` takes `{title, description, requiredSkills[], minYears}`, creates the job, embeds the JD (best-effort) and returns `{ id }`.
- `GET /api/jobs/[id]` returns `JobDetail`.
- `GET /api/applications/[id]/trace` returns `ParseTraceDTO` (`{ trace: null }` when none was recorded). It is separate from `JobDetail` because the board polls that every 5 s.
- `POST /api/jobs/[id]/resumes` takes multipart `files` (PDF only, ≤ 10 MB each, ≤ 20 files). Per file it calls storeResume, creates a Candidate (placeholder name = filename) and upserts an Application. It then calls `start(candidatePipeline, [applicationId])` and saves `workflowRunId`. Returns `{ applications: { id: string; runId: string | null }[] }`.
- `POST /api/applications/[id]/decision` takes an `ApprovalDecision`. Edits are saved to the DRAFT INVITE email (`draftedBy: "recruiter-edited"`), then `resumeHook("approval:<id>", decision)`. Returns 409 if the stage ≠ DRAFTED.
- `POST /api/applications/[id]/attendance` takes `{ attended: boolean }` and is only valid from SCHEDULED. It is idempotent.
- `POST /api/applications/[id]/retry` is only valid from FAILED. It resets the stage to UPLOADED, clears failureReason and starts a new run.
- `GET /api/metrics?jobId=` returns `Metrics`. `GET /api/settings` / `PUT /api/settings` return `SettingsDTO` (upserting RecruiterSettings).
- `GET /api/resumes/[file]` streams `.uploads/<file>` (auth required, with a path-traversal guard).
- `src/app/book/[token]/page.tsx` (public) lists offered slots in the candidate-facing timezone; `POST /api/book/[token]` takes `{ slot }`.
  - It validates that the slot is one of `offeredSlots` and the interview is OFFERED, then re-checks `isSlotStillFree`. If that check fails it returns `CALENDAR_UNAVAILABLE` and books nothing.
  - It then calls `resumeHook("booking:<token>", {slot})`. A second POST after booking returns 409 with the booked slot (replay guard).

`src/lib/metrics.ts`: `export async function getMetrics(recruiterId: string, jobId?: string): Promise<Metrics>`

## D. Dashboard UI (owner: builder-ui)
`src/app/dashboard/**` and `src/components/**`. It consumes only the API routes and `dto.ts` types above.

## E. Fixtures, seed, E2E (owner: builder-fixtures)
`fixtures/`, `scripts/make-fixture-pdfs.ts`, `prisma/seed.ts`, `playwright.config.ts`, `tests/e2e/**`.

## F. Billing
Billing is per recruiter (`recruiterId`). No `Subscription` row means Free. Every amount is integer paise, in fields ending in `Paise`; only `formatPaise()` turns one into rupees.

`src/lib/plans.ts` (pure, client-safe): `PLANS`, `RESERVE_TOKENS_PER_RESUME`, `LIVE_STATUSES`, `TERMINAL_STATUSES`, `PRO_TOTAL_COUNT`, `formatPaise()`, `proUntil()`, `resolveEntitlement()`.

### F1. Usage and quota: `src/lib/usage.ts`
- `export type UsageContext = { recruiterId: string; applicationId?: string }`
- `export async function getQuota(recruiterId: string, now?: Date): Promise<QuotaDTO & { periodId: string }>` loads the recruiter's subscriptions, calls `resolveEntitlement`, and upserts the `UsagePeriod` for that start date. Safe under concurrent first calls.
- `export async function reserveTokens(recruiterId: string, tokens: number): Promise<{ ok: true; periodId: string } | { ok: false; quota: QuotaDTO }>` reserves with one conditional `UPDATE ... WHERE used + reserved + tokens <= limit`. Never read, compare, then write.
- `export async function releasePeriodReservation(periodId: string, tokens: number): Promise<void>` gives back tokens that were never assigned to an application.
- `export async function releaseApplicationReservation(applicationId: string): Promise<void>` returns what is left of the application's reservation. Idempotent: a second call does nothing.
- `export async function recordUsage(ctx: UsageContext, u: { operation: UsageOperation; model: string; inputTokens: number; outputTokens: number; requestId: string }): Promise<void>` never throws.
  - One transaction: insert the `UsageEvent` (duplicate `requestId` = no-op), draw down the application's reservation by up to the tokens used, add the tokens to `usedTokens`.
  - Charged to the application's `usagePeriodId` when it has one, otherwise to the current period.
- `export function anthropicTokens(usage): { inputTokens; outputTokens }` adds cache reads and writes to the input tokens.
- `export function quotaExceeded(quota: QuotaDTO, needed: number): Response` is the shared 402 response.
- `extractProfile`, `judgeSkills`, `draftOutreach` and `embed` take an optional `usage?: UsageContext` and record every provider response, including ones that fail validation, before validating them. `FIXTURE_MODE=1` records fixed token counts; a missing key without fixture mode records nothing.
- **Enforcement** happens at admission only (upload, retry). A run that was admitted always finishes, so `usedTokens` may end slightly over the limit, and the next request is then refused.

### F2. Razorpay: `src/lib/razorpay.ts`, `src/lib/billing.ts`
- `src/lib/razorpay.ts`
  - `export function getRazorpay(): Razorpay | null` is null when `!isRazorpayConfigured()`. `export function __setRazorpayForTests(fake)`.
  - `export function verifyWebhookSignature(rawBody: string, signature: string): boolean` and `export function verifyCheckoutSignature(i: { paymentId: string; subscriptionId: string; signature: string }): boolean`. HMAC-SHA256, compared in constant time; false (never a throw) for a malformed signature or missing secret. Checkout signs `paymentId|subscriptionId` with the key secret.
- `src/lib/billing.ts`
  - `export async function applySubscription(tx: Prisma.TransactionClient, entity: RazorpaySubscription, reportedAt: Date): Promise<{ applied: boolean; subscriptionId: string | null }>` is the only writer of subscription state. It is used by the webhook, verify and cancel.
    - Ignores other plans (`plan_id` is not ours). An unknown subscription is created from `notes.recruiterId`; without that note it is ignored.
    - Ignores state older than `lastEventAt`. On a tie, the status further along (CREATED < AUTHENTICATED < ACTIVE < PENDING < HALTED < PAUSED < terminal) wins. A terminal status never changes.
    - Razorpay timestamps are Unix seconds. A null `current_start` / `current_end` never erases a stored one.
  - `export async function recordPayment(tx, subscriptionId: string, payment): Promise<void>` upserts by `razorpayPaymentId`, whatever the event order.
  - `export async function getBilling(recruiterId: string): Promise<BillingDTO>`
- Routes: `GET /api/billing` → `BillingDTO`; `POST /api/billing/checkout` → `CheckoutDTO`; `POST /api/billing/verify` takes Checkout's `{ razorpay_payment_id, razorpay_subscription_id, razorpay_signature }` → `BillingDTO`; `POST /api/billing/cancel` → `BillingDTO`.
- `POST /api/webhooks/razorpay` (public). Order: 503 when not configured, 401 on a bad signature, then one transaction that inserts `WebhookEvent` (id from `x-razorpay-event-id`) and applies the change. A duplicate id returns 200 without changes. Any failure rolls back and returns 500, so Razorpay retries. Events we do not handle return 200.

### F3. Tests against a real database
`npm run db:test:up` starts a local pgvector container on port 5544 and migrates it. `npm run test:db` runs `tests/integration/**` against it. Those tests only ever use `TEST_DATABASE_URL`, which must be a local host.
