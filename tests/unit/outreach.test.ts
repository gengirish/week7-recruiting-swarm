import type Anthropic from "@anthropic-ai/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { __setAnthropicForTests } from "@/lib/anthropic";
import {
  composeFollowupEmail,
  composeInviteHtml,
  composeReminderEmail,
  draftOutreach,
  htmlToText,
  textToHtml,
} from "@/lib/outreach";
import { computeScore } from "@/lib/scoring";
import type { CandidateProfile } from "@/lib/types";

const profile: CandidateProfile = {
  name: "Asha <b>Verma</b>",
  email: null,
  phone: null,
  location: null,
  summary: "Engineer",
  skills: ["TypeScript", "React", "Node.js"],
  yearsExperience: 6,
  education: [],
  experience: [{ company: "Acme & Co", title: "Senior Engineer", startDate: null, endDate: null, highlights: [] }],
};

afterEach(() => __setAnthropicForTests(undefined));

describe("textToHtml / htmlToText", () => {
  it("splits paragraphs and escapes", () => {
    expect(textToHtml("Hi <x>\n\nA & B")).toBe("<p>Hi &lt;x&gt;</p>\n<p>A &amp; B</p>");
  });
  it("round trips", () => {
    const t = 'Hello there\n\nSecond "para" & more <tag>';
    expect(htmlToText(textToHtml(t))).toBe(t);
  });
});

describe("draftOutreach fixture mode", () => {
  it("is deterministic, uses profile facts and escapes", async () => {
    __setAnthropicForTests(null);
    const score = computeScore({
      cosine: 0.6,
      candidateSkills: profile.skills,
      requiredSkills: ["React"],
      yearsExperience: 6,
      minYears: 3,
    });
    const a = await draftOutreach({ profile, job: { title: "Staff Engineer", description: "d" }, score });
    const b = await draftOutreach({ profile, job: { title: "Staff Engineer", description: "d" }, score });
    expect(a).toEqual(b);
    expect(a.source).toBe("template");
    expect(a.subject).toContain("Staff Engineer");
    expect(a.bodyHtml).toContain("Senior Engineer at Acme &amp; Co");
    expect(a.bodyHtml).not.toContain("<b>");
    expect(a.bodyHtml).toContain("<p>");
  });
});

describe("draftOutreach source", () => {
  const score = computeScore({
    cosine: 0.6,
    candidateSkills: profile.skills,
    requiredSkills: ["React"],
    yearsExperience: 6,
    minYears: 3,
  });
  const input = { profile, job: { title: "Staff Engineer", description: "d" }, score };
  const fakeClient = (create: () => Promise<unknown>) =>
    __setAnthropicForTests({ messages: { create } } as unknown as Anthropic);

  afterEach(() => vi.restoreAllMocks());

  it("reports claude when the tool call is usable", async () => {
    fakeClient(async () => ({
      content: [{ type: "tool_use", id: "t1", name: "write_outreach", input: { subject: " Hello ", body: "Hi Asha" } }],
    }));
    expect(await draftOutreach(input)).toEqual({ subject: "Hello", bodyHtml: "<p>Hi Asha</p>", source: "claude" });
  });

  it("reports template when the Claude call throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    fakeClient(async () => {
      throw new Error("overloaded");
    });
    const d = await draftOutreach(input);
    expect(d.source).toBe("template");
    expect(d.bodyHtml).toContain("Staff Engineer");
  });

  it("reports template when Claude returns no usable tool call", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    fakeClient(async () => ({ content: [{ type: "text", text: "Sure!" }] }));
    expect((await draftOutreach(input)).source).toBe("template");
  });
});

describe("composeInviteHtml", () => {
  it("includes all slots, booking url, escapes", () => {
    const html = composeInviteHtml({
      bodyHtml: "<p>Hi</p>",
      slots: [
        { start: "2026-12-07T04:30:00.000Z", end: "2026-12-07T05:00:00.000Z" },
        { start: "2026-12-08T05:30:00.000Z", end: "2026-12-08T06:00:00.000Z" },
        { start: "2026-12-09T06:30:00.000Z", end: "2026-12-09T07:00:00.000Z" },
      ],
      bookingUrl: "https://app.test/book/tok?a=1&b=2",
      timezone: "Asia/Kolkata",
      recruiterName: "Ravi <script>",
    });
    expect(html.match(/<li>/g)).toHaveLength(3);
    expect(html).toContain("10:00");
    expect(html).toContain('href="https://app.test/book/tok?a=1&amp;b=2"');
    expect(html).toContain("Pick a time");
    expect(html).toContain("Ravi &lt;script&gt;");
    expect(html).not.toContain("<script>");
  });
});

describe("follow-up and reminders", () => {
  it("follow-up has booking link and escaped name", () => {
    const e = composeFollowupEmail({ candidateName: "<i>Sam</i> Lee", jobTitle: "Dev", bookingUrl: "https://x.test/b" });
    expect(e.bodyHtml).toContain("https://x.test/b");
    expect(e.bodyHtml).not.toContain("<i>");
  });
  it("reminders differ by kind and include meet link when present", () => {
    const base = {
      candidateName: "Sam Lee",
      jobTitle: "Dev",
      startsAt: "2026-12-07T04:30:00.000Z",
      timezone: "Asia/Kolkata",
    };
    const r24 = composeReminderEmail({ ...base, kind: "REMINDER_24H", meetUrl: "https://meet.google.com/abc" });
    const r1 = composeReminderEmail({ ...base, kind: "REMINDER_1H", meetUrl: null });
    expect(r24.subject).toContain("tomorrow");
    expect(r24.bodyHtml).toContain("https://meet.google.com/abc");
    expect(r1.subject).toContain("Starting soon");
    expect(r1.bodyHtml).not.toContain("meet.google");
  });
});
