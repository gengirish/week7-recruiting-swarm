import { readFileSync } from "node:fs";
import path from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { __setAnthropicForTests } from "@/lib/anthropic";
import { ExtractionError, extractProfile, normalizeSkill } from "@/lib/extract";
import { createParseTrace, ParseTraceSchema } from "@/lib/parse-trace";

const load = (n: string) => JSON.parse(readFileSync(path.join(process.cwd(), "tests/fixtures/claude", n), "utf8"));

function fakeClient(responses: unknown[]) {
  const create = vi.fn();
  for (const r of responses) create.mockResolvedValueOnce(r);
  return { client: { messages: { create } } as unknown as Anthropic, create };
}

afterEach(() => __setAnthropicForTests(undefined));

describe("normalizeSkill", () => {
  it("maps aliases and title-cases unknowns", () => {
    expect(normalizeSkill("JS")).toBe("JavaScript");
    expect(normalizeSkill(" k8s ")).toBe("Kubernetes");
    expect(normalizeSkill("Postgres")).toBe("PostgreSQL");
    expect(normalizeSkill("React.js")).toBe("React");
    expect(normalizeSkill("NodeJS")).toBe("Node.js");
    expect(normalizeSkill("GCP")).toBe("Google Cloud");
    expect(normalizeSkill("data modeling")).toBe("Data Modeling");
  });

  it("maps the new bare names and displays dbt in lower case", () => {
    expect(normalizeSkill("spark")).toBe("Spark");
    expect(normalizeSkill("AIRFLOW")).toBe("Airflow");
    expect(normalizeSkill("DBT")).toBe("dbt");
    expect(normalizeSkill("pyspark")).toBe("PySpark");
    expect(normalizeSkill("spring boot")).toBe("Spring Boot");
    expect(normalizeSkill("php")).toBe("PHP");
  });

  it("strips Apache and a trailing version when the rest is a known alias", () => {
    expect(normalizeSkill("Apache Spark")).toBe("Spark");
    expect(normalizeSkill("Apache Airflow")).toBe("Airflow");
    expect(normalizeSkill("React 18")).toBe("React");
    expect(normalizeSkill("Python 3.11")).toBe("Python");
    expect(normalizeSkill("Vue v3")).toBe("Vue.js");
    expect(normalizeSkill("Angular 2+")).toBe("Angular");
    expect(normalizeSkill("Java 8")).toBe("Java");
    expect(normalizeSkill("Apache Spark 3.5")).toBe("Spark");
  });

  it("leaves text alone when the stripped base is not a known alias", () => {
    expect(normalizeSkill("SOC 2")).toBe("Soc 2");
    expect(normalizeSkill("ISO 27001")).toBe("Iso 27001");
    expect(normalizeSkill("ISO 9001")).toBe("Iso 9001");
    expect(normalizeSkill("Route 53")).toBe("Route 53");
    expect(normalizeSkill("Office 365")).toBe("Office 365");
    expect(normalizeSkill("Apache")).toBe("Apache");
    expect(normalizeSkill("Apache Kafkaesque")).toBe("Apache Kafkaesque");
  });
});

describe("extractProfile (real mode, mocked client)", () => {
  it("validates, normalises and dedupes skills", async () => {
    const { client, create } = fakeClient([load("profile-good-1.json")]);
    __setAnthropicForTests(client);
    const p = await extractProfile(new Uint8Array([37, 80, 68, 70]));
    expect(p.name).toBe("Asha Verma");
    expect(p.skills).toEqual(["JavaScript", "TypeScript", "React", "Node.js", "PostgreSQL", "Kubernetes"]);
    const args = create.mock.calls[0][0];
    expect(args.model).toBe("claude-sonnet-5-5");
    expect(args.messages[0].content[0].type).toBe("document");
    expect(args.messages[0].content[0].source.media_type).toBe("application/pdf");
    expect(args.tools[0].name).toBe("record_profile");
    expect(args.tools[0].input_schema.$schema).toBeUndefined();
  });

  it("accepts a second good fixture with nulls", async () => {
    const { client } = fakeClient([load("profile-good-2.json")]);
    __setAnthropicForTests(client);
    const p = await extractProfile(new Uint8Array([1]));
    expect(p.yearsExperience).toBeNull();
    expect(p.skills).toEqual(["Python", "Google Cloud", "Terraform"]);
  });

  it("retries once then succeeds", async () => {
    const { client, create } = fakeClient([load("profile-malformed.json"), load("profile-good-2.json")]);
    __setAnthropicForTests(client);
    const p = await extractProfile(new Uint8Array([1]));
    expect(p.name).toBe("Marcus Lee");
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("throws ExtractionError after retry on malformed output", async () => {
    const { client, create } = fakeClient([load("profile-malformed.json"), load("profile-malformed.json")]);
    __setAnthropicForTests(client);
    await expect(extractProfile(new Uint8Array([1]))).rejects.toBeInstanceOf(ExtractionError);
    expect(create).toHaveBeenCalledTimes(2);
  });
});

describe("extractProfile (fixture mode)", () => {
  it("derives a generic profile from the filename when no fixture file exists", async () => {
    __setAnthropicForTests(null);
    const p = await extractProfile(new Uint8Array([1]), { filenameHint: "no-such-person-xyz.pdf" });
    expect(p.name).toBe("No Such Person Xyz");
    expect(p.skills.length).toBeGreaterThan(0);
  });
});

describe("extractProfile trace", () => {
  const pdf = new Uint8Array([1]);
  const withThinking = (res: { content: unknown[] }, ...thinking: string[]) => ({
    ...res,
    content: [...thinking.map((t) => ({ type: "thinking", thinking: t, signature: "sig" })), ...res.content],
  });

  it("asks for readable reasoning and records each step in order", async () => {
    const { client, create } = fakeClient([withThinking(load("profile-good-1.json"), "Dates run 2018 to now.", "So about 6 years.")]);
    __setAnthropicForTests(client);
    const trace = createParseTrace();
    await extractProfile(pdf, { trace });

    expect(create.mock.calls[0][0].thinking).toEqual({ type: "adaptive", display: "summarized" });
    const t = ParseTraceSchema.parse(trace.build());
    expect(t.source).toBe("claude");
    expect(t.steps.map((s) => s.lane)).toEqual(["claude", "claude", "validation", "skills"]);
    expect(t.steps[0].text).toBe("Dates run 2018 to now.\n\nSo about 6 years.");
    expect(t.steps[1].items).toEqual(["phone: not found in the resume"]);
    expect(t.steps[3].items).toContain("k8s → Kubernetes");
    expect(t.steps[3].items).toContain("javascript → duplicate of JavaScript, removed");
  });

  it("says so when the response has no reasoning text", async () => {
    const { client } = fakeClient([withThinking(load("profile-good-2.json"), "")]);
    __setAnthropicForTests(client);
    const trace = createParseTrace();
    await extractProfile(pdf, { trace });
    expect(trace.build().steps[0].summary).toBe("No reasoning returned");
  });

  it("keeps both tries when validation fails twice", async () => {
    const { client } = fakeClient([load("profile-malformed.json"), load("profile-malformed.json")]);
    __setAnthropicForTests(client);
    const trace = createParseTrace();
    await expect(extractProfile(pdf, { trace })).rejects.toBeInstanceOf(ExtractionError);
    const failed = trace.build().steps.filter((s) => s.lane === "validation");
    expect(failed.map((s) => [s.attempt, s.status])).toEqual([[1, "error"], [2, "error"]]);
    expect(failed[0].items.length).toBeGreaterThan(0);
  });

  it("records an API failure and rethrows it unchanged", async () => {
    const boom = new Error("overloaded");
    const create = vi.fn().mockRejectedValue(boom);
    __setAnthropicForTests({ messages: { create } } as unknown as Anthropic);
    const trace = createParseTrace();
    await expect(extractProfile(pdf, { trace })).rejects.toBe(boom);
    expect(trace.build().steps).toMatchObject([{ title: "Request failed", status: "error", text: "overloaded" }]);
  });

  it("never presents a fixture profile as Claude's work", async () => {
    __setAnthropicForTests(null);
    const trace = createParseTrace();
    await extractProfile(pdf, { filenameHint: "no-such-person-xyz.pdf", trace });
    const t = trace.build();
    expect(t).toMatchObject({ source: "fixture", model: null });
    expect(t.steps[0]).toMatchObject({ title: "Claude was not called", status: "warn" });
  });
});
