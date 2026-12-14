# Recruiting Swarm (P4)

An agentic hiring pipeline: **resume → structured profile → fit score against a JD → personalised outreach → booked interview**. A recruiter approves every email in a Next.js dashboard before it is sent, and the dashboard measures booking and show-up rates.

- [problem-statement.md](problem-statement.md): the W07 brief.
- [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md): architecture, data model, build phases.
- [docs/CONTRACTS.md](docs/CONTRACTS.md): module signatures and behaviour rules.

## Architecture

```mermaid
flowchart LR
  R[Recruiter dashboard<br/>Next 16 + Clerk] -- upload PDFs --> U[/api/jobs/:id/resumes/]
  U --> B[(Vercel Blob<br/>private)]
  U -- start --> W

  subgraph W[candidatePipeline · Vercel Workflow]
    direction TB
    P[1 parse<br/>Claude reads PDF] --> E[2 embed<br/>Voyage voyage-3.5]
    E --> S[3 score<br/>pgvector cosine + skills]
    S --> D[4 draft<br/>Claude outreach]
    D --> H{{5 approval hook}}
    H -- approve --> O[6 propose slots<br/>Google freebusy + AgentMail]
    O --> K{{7 booking hook<br/>vs sleep 5d → follow-up → expire}}
    K -- slot picked --> I[8 book<br/>Calendar event + Meet]
    I --> M[9 reminders<br/>T-24h, T-1h]
  end

  R -- Approve / Edit / Reject --> H
  C[Candidate<br/>/book/:token] -- pick slot --> K
  W <--> DB[(Neon Postgres<br/>pgvector + HNSW)]
```

Every step re-reads its row and short-circuits when the application is already past that stage, so replays are idempotent. Every external client has an `isXConfigured()` guard and a deterministic fixture mode (`FIXTURE_MODE=1`), so the pipeline runs end to end without any API keys.

| Concern | Choice |
|---|---|
| Resume parsing | Claude (`claude-sonnet-5-5`) reads the PDF as a document block and returns a zod-validated `CandidateProfile` via a tool call. Open a candidate and choose **Parser reasoning** to see each step, with Claude's reasoning summary, as a swimlane |
| Embeddings | Voyage AI `voyage-3.5`, 1024 dims, stored in pgvector with HNSW cosine indexes. Each vector records its model, and vectors from different models are never compared |
| Fit score | `0.7 × semantic (cosine rescaled 0.2–0.9 → 0–100) + 0.3 × required-skill coverage`. Skills match by name and alias first; Claude then checks the ones still missing and must quote the profile |
| Orchestration | Vercel Workflow: durable steps, hooks for approval and booking, durable sleeps for reminders |
| Email | AgentMail, with a signed webhook for delivered / bounced tracking. Only `src/lib/agentmail.ts` knows the provider |
| Calendar | Google Calendar through the recruiter's Clerk Google OAuth token |

## Plans and billing

| | Free | Pro |
|---|---|---|
| Price | ₹0 | 99,900 paise (₹999) a month |
| Tokens per period | 100,000 (about 6 resumes) | 1,000,000 (about 60 resumes) |
| Period | Calendar month, UTC | Razorpay billing cycle |

- **Metering.** Every Claude and Voyage call writes a `UsageEvent` and adds to the recruiter's `UsagePeriod`.
- **Enforcement.** An upload reserves 20,000 tokens per resume before anything is stored. If the batch does not fit, the API returns `402 QUOTA_EXCEEDED`. The reservation is one conditional `UPDATE`, so parallel uploads cannot pass the limit together. A resume that has started always finishes.
- **Subscription state.** `POST /api/webhooks/razorpay` checks the signature, skips duplicates by event id, and ignores events older than the state it holds.
- **Money** is stored as integer paise and turned into rupees only for display.
- Free is not a Razorpay plan, because Razorpay rejects plans under 100 paise. No subscription means Free.

Plans live in [src/lib/plans.ts](src/lib/plans.ts). The rules are in [docs/CONTRACTS.md](docs/CONTRACTS.md), section F.

### Razorpay setup

1. Put test-mode `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` in `.env.local`.
2. Run `npm run razorpay:setup`. It finds or creates the Pro plan and prints `RAZORPAY_PLAN_ID_PRO`.
3. In the Razorpay dashboard, add a webhook to `https://<your-app>/api/webhooks/razorpay`, select the `subscription.*` events the script lists, and save the secret as `RAZORPAY_WEBHOOK_SECRET`.
4. Upgrade at `/dashboard/billing` with a [test card](https://razorpay.com/docs/payments/subscriptions/test/). On the subscription's page in the Razorpay dashboard, **Charge this now** simulates a renewal or a failed payment.

Live mode has its own keys, plan and webhook secret.

## Local setup

```bash
npm install
cp .env.example .env.local        # then fill in, or pull: vercel env pull .env.local
npm run db:deploy                 # applies migrations (pgvector + HNSW)
npm run db:seed                   # 2 sample jobs, plus billing test accounts on a local database
npm run dev
```

Useful flags in `.env.local`:
- `FIXTURE_MODE=1`: Anthropic, Voyage, AgentMail and Google return canned data.
- `E2E_BYPASS_CLERK=1` and `NEXT_PUBLIC_E2E_BYPASS=1`: skip sign-in and use a fixed recruiter id.
- `WORKFLOW_SLEEP_OVERRIDE=1m`: shorten every durable sleep to test follow-ups and reminders.

The seed creates one account per billing state (`user_seed_free-new`, `-free-near-limit`, `-free-over-limit`, `-pro-active`, `-pro-pending`, `-pro-cancelled`, `-pro-halted`). To see a state in the UI, run `SEED_BILLING_SCENARIO=pro-pending npm run db:seed`, which applies it to `SEED_RECRUITER_ID` (default: the E2E recruiter). Hosted databases are skipped unless `SEED_BILLING=1`.

Regenerate the synthetic resume PDFs with `npm run fixtures:pdf`. The people in `fixtures/` are fictional.

## Tests

```bash
npm test               # Vitest unit tests (run from a C:/ path on Windows, not c:/)
npm run db:test:up     # local Postgres with pgvector in Docker, migrated
npm run test:db        # quota and webhook tests against it
E2E_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5544/recruiting npm run test:e2e
```

The E2E suite uploads, approves, books, rejects, hits the quota and upgrades through a signed webhook. It writes to its database, so it needs `E2E_DATABASE_URL` to be a local one. Seed that database first.

## Deploy (Vercel)

The project is linked as `recruiting-swarm`. The `vercel-build` script runs `prisma generate && prisma migrate deploy && next build`, so migrations apply on every deploy.

| Variable | Required | Notes |
|---|---|---|
| `DATABASE_URL`, `DIRECT_URL` | yes | Neon pooled + direct URLs |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` | yes | Clerk app "Recruiting Swarm" |
| `BLOB_STORE_ID` (or `BLOB_READ_WRITE_TOKEN`) | yes | Set when the Blob store `recruiting-swarm-resumes` is connected; auth is OIDC on Vercel. Locally, without either, resumes go to `.uploads/` |
| `ANTHROPIC_API_KEY`, `VOYAGE_API_KEY` | for real parsing/scoring | fixture behaviour without them |
| `AGENTMAIL_API_KEY`, `AGENTMAIL_INBOX` | for real email | the inbox is the sender address. Without them, approved applications fail with "Email is not set up". `FIXTURE_MODE=1` logs emails instead |
| `AGENTMAIL_WEBHOOK_SECRET` | for delivery tracking | signing secret of an AgentMail webhook pointing at `/api/email/events`, with the events `message.delivered`, `message.bounced`, `message.rejected` and `message.opened` |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_PLAN_ID_PRO` | for upgrades | without them everyone is on Free and the billing page says payments are not set up |
| `RAZORPAY_WEBHOOK_SECRET` | for upgrades | without it the webhook returns 503 |
| `APP_URL` | no | defaults to the Vercel production / preview URL |

Google Calendar needs custom Google OAuth credentials on the Clerk Google connection, with the `calendar.events` and `calendar.freebusy` scopes. Clerk's shared development credentials cannot return Google tokens, so without custom credentials an approved application fails before the invite is sent. Recruiters who linked Google before the switch must connect it again. Set `FIXTURE_MODE=1` to demo scheduling without Google (this also turns Anthropic, Voyage and AgentMail into fixtures).
