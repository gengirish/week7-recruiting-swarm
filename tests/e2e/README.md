# E2E tests

The specs write jobs, applications and billing rows, so they only run against a local database.

1. Start and migrate it: `npm run db:test:up` (Docker).
2. Seed it: `DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5544/recruiting DIRECT_URL=postgresql://postgres:postgres@127.0.0.1:5544/recruiting FIXTURE_MODE=1 npx tsx prisma/seed.ts`.
3. Generate fixture PDFs if missing: `npm run fixtures:pdf`.
4. Run `npx playwright install chromium` once, then `E2E_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5544/recruiting npm run test:e2e`. It starts `next dev` on port 3100 in fixture mode with Clerk bypassed.
5. The recruiter is `user_e2e_recruiter`. `billing.spec.ts` signs its own Razorpay events with a test secret, so no Razorpay account is needed.
