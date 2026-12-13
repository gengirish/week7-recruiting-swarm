# E2E tests

The specs write jobs, applications and billing rows, so they only run against a local database.

1. Start and migrate it: `npm run db:test:up` (Docker).
2. Seed it: `DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5544/recruiting DIRECT_URL=postgresql://postgres:postgres@127.0.0.1:5544/recruiting FIXTURE_MODE=1 npx tsx prisma/seed.ts`.
3. Generate fixture PDFs if missing: `npm run fixtures:pdf`.
4. Run `npx playwright install chromium` once, then `E2E_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5544/recruiting npm run test:e2e`. It starts `next dev` on port 3100 in fixture mode with Clerk bypassed.
5. The recruiter is `user_e2e_recruiter`. `billing.spec.ts` signs its own Razorpay events with a test secret, so no Razorpay account is needed.
6. On a slow machine, set `E2E_BUILD=1` to test a production build instead of `next dev`. Interview waits are cut to 5 seconds, so a dev server that is still compiling can let an offer expire mid-test. It also works around "Another next dev server is already running".
