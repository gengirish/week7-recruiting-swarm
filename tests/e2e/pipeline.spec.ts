import { expect, test, type Locator, type Page } from "@playwright/test";
import { resolve } from "path";
import { clearApplications, setBillingState, withDb } from "./billing-state";

const JOB_ID = "seed_job_fullstack";
const JOB_URL = `/dashboard/jobs/${JOB_ID}`;
const resume = (stem: string) => resolve(process.cwd(), "fixtures", "resumes", `${stem}.pdf`);

test.skip(!process.env.DATABASE_URL, "DATABASE_URL is not set (see tests/e2e/README.md): E2E needs a real Postgres.");

/** Kanban card for a candidate name in a given stage. Earlier runs leave cards in other stages, so always filter by stage. */
function card(page: Page, name: string, stage: string): Locator {
  return page.locator(`[data-testid="application-card"][data-stage="${stage}"]`).filter({ hasText: name });
}

async function waitForCard(page: Page, name: string, stage: string, timeout = 90_000) {
  await expect
    .poll(async () => card(page, name, stage).count(), { timeout, intervals: [1000, 2000, 3000] })
    .toBeGreaterThan(0);
}

/** What the database says. The board moves cards before the server answers, so a card alone proves nothing. */
const saved = (name: string) =>
  withDb((db) =>
    db.application.findFirst({
      where: { jobId: JOB_ID, candidate: { name } },
      select: { stage: true, rejectionReason: true, interview: { select: { status: true } } },
    }),
  );

async function upload(page: Page, ...stems: string[]) {
  await page.getByTestId("upload-input").setInputFiles(stems.map(resume));
}

test.describe.serial("recruiting pipeline", () => {
  // Earlier runs use up the Free quota and leave cards behind, so start from a fresh account and an empty board.
  test.beforeAll(async () => {
    await setBillingState("free-new");
    await clearApplications(JOB_ID);
  });

  test("upload, rank, approve, book", async ({ page, request }) => {
    await page.goto(JOB_URL);
    await expect(page.getByTestId("upload-input")).toBeAttached();

    await upload(page, "ava-chen-fullstack", "lena-park-junior-web");

    await waitForCard(page, "Ava Chen", "DRAFTED");
    await waitForCard(page, "Lena Park", "DRAFTED");

    // Ranking: the strong fit sits above the weak fit.
    const ava = card(page, "Ava Chen", "DRAFTED").first();
    const lena = card(page, "Lena Park", "DRAFTED").first();
    const avaBox = await ava.boundingBox();
    const lenaBox = await lena.boundingBox();
    expect(avaBox).not.toBeNull();
    expect(lenaBox).not.toBeNull();
    expect(avaBox!.y).toBeLessThan(lenaBox!.y);

    // Approve Ava from the drawer.
    await ava.click();
    const drawer = page.getByTestId("drawer");
    await expect(drawer).toBeVisible();
    await drawer.getByTestId("approve-button").click();
    await waitForCard(page, "Ava Chen", "INVITED");

    // Find the booking URL through the API.
    const res = await request.get(`/api/jobs/${JOB_ID}`);
    expect(res.ok()).toBe(true);
    const body = await res.json();
    const detail = body.data ?? body;
    type App = {
      stage: string;
      candidate: { name: string };
      interview: { status: string; bookingUrl: string } | null;
    };
    const apps = (detail.applications as App[]).filter(
      (a) => a.candidate.name === "Ava Chen" && a.stage === "INVITED" && a.interview,
    );
    expect(apps.length).toBeGreaterThan(0);
    const bookingUrl = apps[0].interview!.bookingUrl;

    // Reload so the fast polling after Approve is over, and leave the board open while the candidate books.
    await page.goto(JOB_URL);
    await waitForCard(page, "Ava Chen", "INVITED");

    // Candidate books the first slot in their own tab.
    const candidate = await page.context().newPage();
    await candidate.goto(bookingUrl);
    const slots = candidate.getByRole("radio");
    await expect(slots.first()).toBeVisible();
    await slots.first().click();
    await candidate.getByRole("button", { name: /confirm/i }).click();
    await expect(candidate.getByText(/confirmed|booked|all set|see you/i).first()).toBeVisible({ timeout: 30_000 });

    // The open board picks up the booking without a reload.
    await waitForCard(page, "Ava Chen", "SCHEDULED", 60_000);
    await expect.poll(() => saved("Ava Chen")).toMatchObject({ stage: "SCHEDULED", interview: { status: "BOOKED" } });
  });

  test("reject flow", async ({ page }) => {
    await page.goto(JOB_URL);
    await upload(page, "marcus-obi-fullstack");
    await waitForCard(page, "Marcus Obi", "DRAFTED");

    await card(page, "Marcus Obi", "DRAFTED").first().click();
    const drawer = page.getByTestId("drawer");
    await expect(drawer).toBeVisible();
    await drawer.getByTestId("reject-button").click(); // opens the reason box; the second click confirms
    await drawer.getByTestId("reject-reason").fill("Not a match for the current opening");
    await drawer.getByTestId("reject-button").click();

    await waitForCard(page, "Marcus Obi", "REJECTED", 60_000);
    await expect
      .poll(() => saved("Marcus Obi"), { timeout: 30_000 })
      .toMatchObject({ stage: "REJECTED", rejectionReason: "Not a match for the current opening" });
  });
});
