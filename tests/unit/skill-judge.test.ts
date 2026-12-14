import type Anthropic from "@anthropic-ai/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { __setAnthropicForTests } from "@/lib/anthropic";
import { judgeSkills } from "@/lib/skill-judge";
import type { CandidateProfile } from "@/lib/types";

const profile: CandidateProfile = {
  name: "Priya Natarajan",
  email: "priya@example.com",
  phone: "+91 98765 43210",
  location: "Pune, India",
  summary: "A summary Claude wrote that mentions Terraform.",
  skills: ["Python", "SQL"],
  yearsExperience: 6,
  education: [{ institution: "IIT Madras", degree: "BTech", field: "Computer Science", startYear: 2014, endYear: 2018 }],
  experience: [
    {
      company: "Acme Data",
      title: "Data Engineer",
      startDate: "2020",
      endDate: null,
      highlights: ["Orchestrated  nightly\nDAG pipelines with Dagster", "Ran event streaming on Redpanda"],
    },
  ],
};

const toolReply = (input: unknown) => ({ content: [{ type: "tool_use", id: "t1", name: "record_skill_evidence", input }] });

function fake(reply: unknown | Error) {
  const create = vi.fn();
  if (reply instanceof Error) create.mockRejectedValue(reply);
  else create.mockResolvedValue(reply);
  __setAnthropicForTests({ messages: { create } } as unknown as Anthropic);
  return create;
}

afterEach(() => {
  __setAnthropicForTests(undefined);
  vi.restoreAllMocks();
});

describe("judgeSkills", () => {
  it("returns verified evidence using the missingSkills spelling", async () => {
    const create = fake(
      toolReply({
        matches: [
          { skill: "airflow", quote: "orchestrated nightly dag pipelines with dagster" },
          { skill: "Kafka", quote: "Ran event streaming on Redpanda" },
        ],
      }),
    );
    const out = await judgeSkills({ profile, missingSkills: ["Airflow", "Kafka"] });
    expect(out).toEqual([
      { skill: "Airflow", evidence: "orchestrated nightly dag pipelines with dagster" },
      { skill: "Kafka", evidence: "Ran event streaming on Redpanda" },
    ]);
    const args = create.mock.calls[0][0];
    expect(args.model).toBe("claude-sonnet-5-5");
    expect(args.tools[0].name).toBe("record_skill_evidence");
    expect(args.tool_choice).toEqual({ type: "auto" });
  });

  it("drops a quote that is not in the profile", async () => {
    fake(toolReply({ matches: [{ skill: "Airflow", quote: "Led Airflow migrations at scale" }] }));
    expect(await judgeSkills({ profile, missingSkills: ["Airflow"] })).toEqual([]);
  });

  it("needs whole words, so JavaScript is not evidence of Java", async () => {
    const js = { ...profile, skills: ["JavaScript"] };
    fake(toolReply({ matches: [{ skill: "Java", quote: "Java" }] }));
    expect(await judgeSkills({ profile: js, missingSkills: ["Java"] })).toEqual([]);
    const both = { ...profile, skills: ["JavaScript, Java (Spring)"] };
    expect(await judgeSkills({ profile: both, missingSkills: ["Java"] })).toEqual([{ skill: "Java", evidence: "Java" }]);
  });

  it("does not accept a quote taken from the summary", async () => {
    fake(toolReply({ matches: [{ skill: "Terraform", quote: "mentions Terraform" }] }));
    expect(await judgeSkills({ profile, missingSkills: ["Terraform"] })).toEqual([]);
  });

  it("drops skills that were not asked for, duplicates and very short quotes", async () => {
    fake(
      toolReply({
        matches: [
          { skill: "Rust", quote: "Python" },
          { skill: "Airflow", quote: "Dagster" },
          { skill: "Apache Airflow", quote: "DAG pipelines" },
          { skill: "Kafka", quote: "SQ" },
        ],
      }),
    );
    const out = await judgeSkills({ profile, missingSkills: ["Airflow", "Kafka"] });
    expect(out).toEqual([{ skill: "Airflow", evidence: "Dagster" }]);
  });

  it("returns [] without a client", async () => {
    __setAnthropicForTests(null);
    expect(await judgeSkills({ profile, missingSkills: ["Airflow"] })).toEqual([]);
  });

  it("makes no call when nothing is missing", async () => {
    const create = fake(toolReply({ matches: [] }));
    expect(await judgeSkills({ profile, missingSkills: [] })).toEqual([]);
    expect(create).not.toHaveBeenCalled();
  });

  it("returns [] and does not throw when the API rejects", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    fake(new Error("overloaded"));
    expect(await judgeSkills({ profile, missingSkills: ["Airflow"] })).toEqual([]);
  });

  it("returns [] when there is no tool call or the output is malformed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    fake({ content: [{ type: "text", text: "Airflow, I think" }] });
    expect(await judgeSkills({ profile, missingSkills: ["Airflow"] })).toEqual([]);
    fake(toolReply({ matches: "nope" }));
    expect(await judgeSkills({ profile, missingSkills: ["Airflow"] })).toEqual([]);
  });

  it("does not send personal details or the summary", async () => {
    const create = fake(toolReply({ matches: [] }));
    await judgeSkills({ profile, missingSkills: ["Airflow"] });
    const sent = JSON.stringify(create.mock.calls[0][0].messages);
    for (const secret of ["Priya", "priya@example.com", "98765", "Pune", "A summary Claude wrote"]) {
      expect(sent).not.toContain(secret);
    }
    expect(sent).toContain("Dagster");
    expect(sent).toContain("IIT Madras");
  });
});
