import { readFileSync } from "node:fs";
import path from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { __setAnthropicForTests } from "@/lib/anthropic";
import { ExtractionError, extractProfile, normalizeSkill } from "@/lib/extract";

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
