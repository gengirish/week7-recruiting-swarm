import { readFile } from "node:fs/promises";
import path from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { CLAUDE_MODEL, getAnthropic } from "@/lib/anthropic";
import { logEvent } from "@/lib/log";
import { CandidateProfileSchema, type CandidateProfile } from "@/lib/types";

export class ExtractionError extends Error {
  constructor(
    message: string,
    public readonly causeDetail?: unknown,
  ) {
    super(message);
    this.name = "ExtractionError";
  }
}

const ALIASES: Record<string, string> = {
  js: "JavaScript",
  javascript: "JavaScript",
  ts: "TypeScript",
  typescript: "TypeScript",
  k8s: "Kubernetes",
  kubernetes: "Kubernetes",
  postgres: "PostgreSQL",
  postgresql: "PostgreSQL",
  psql: "PostgreSQL",
  reactjs: "React",
  "react.js": "React",
  react: "React",
  node: "Node.js",
  nodejs: "Node.js",
  "node.js": "Node.js",
  nextjs: "Next.js",
  "next.js": "Next.js",
  vue: "Vue.js",
  vuejs: "Vue.js",
  "vue.js": "Vue.js",
  gcp: "Google Cloud",
  "google cloud": "Google Cloud",
  "google cloud platform": "Google Cloud",
  aws: "AWS",
  "amazon web services": "AWS",
  azure: "Azure",
  py: "Python",
  python: "Python",
  golang: "Go",
  go: "Go",
  "c#": "C#",
  csharp: "C#",
  "c++": "C++",
  cpp: "C++",
  mongo: "MongoDB",
  mongodb: "MongoDB",
  mysql: "MySQL",
  sql: "SQL",
  html: "HTML",
  css: "CSS",
  graphql: "GraphQL",
  docker: "Docker",
  terraform: "Terraform",
  ml: "Machine Learning",
  "machine learning": "Machine Learning",
  ci: "CI/CD",
  "ci/cd": "CI/CD",
  "rest api": "REST APIs",
  "rest apis": "REST APIs",
  rest: "REST APIs",
  tailwind: "Tailwind CSS",
  tailwindcss: "Tailwind CSS",
  "tailwind css": "Tailwind CSS",
  redis: "Redis",
  kafka: "Kafka",
  llm: "LLMs",
  llms: "LLMs",
};

export function normalizeSkill(s: string): string {
  const t = s.trim().replace(/\s+/g, " ");
  if (!t) return "";
  const known = ALIASES[t.toLowerCase()];
  if (known) return known;
  return t
    .split(" ")
    .map((w) => (w.length === 0 ? w : w[0].toUpperCase() + w.slice(1).toLowerCase()))
    .join(" ");
}

function dedupeSkills(skills: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of skills) {
    const n = normalizeSkill(s);
    const key = n.toLowerCase();
    if (!n || seen.has(key)) continue;
    seen.add(key);
    out.push(n);
  }
  return out;
}

function finalize(p: CandidateProfile): CandidateProfile {
  return { ...p, skills: dedupeSkills(p.skills) };
}

const TOOL_NAME = "record_profile";

function profileJsonSchema(): Anthropic.Tool["input_schema"] {
  const schema = z.toJSONSchema(CandidateProfileSchema) as Record<string, unknown>;
  delete schema.$schema;
  return schema as Anthropic.Tool["input_schema"];
}

const SYSTEM = `You extract structured candidate profiles from resume PDFs.
Rules:
- Call the ${TOOL_NAME} tool exactly once with the profile. Do not reply with plain text.
- Use only facts present in the resume. Use null for anything not stated. Never invent employers, dates, or skills.
- Normalise skill names to canonical forms (e.g. "JavaScript" not "JS", "Kubernetes" not "k8s", "PostgreSQL" not "Postgres").
- Estimate yearsExperience from employment dates.
- Keep at most 4 concrete highlights per role.`;

function profileFromFilename(hint: string | undefined): CandidateProfile {
  const stem = hint ? path.basename(hint, path.extname(hint)) : "candidate";
  const name =
    stem
      .replace(/[-_.]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .split(" ")
      .filter(Boolean)
      .map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase())
      .join(" ") || "Unknown Candidate";
  return {
    name,
    email: null,
    phone: null,
    location: null,
    summary: `Fixture profile generated for ${name}.`,
    skills: ["JavaScript", "TypeScript", "React", "Node.js"],
    yearsExperience: 4,
    education: [],
    experience: [
      {
        company: "Example Corp",
        title: "Software Engineer",
        startDate: "2021",
        endDate: null,
        highlights: ["Built and shipped web application features"],
      },
    ],
  };
}

async function fixtureProfile(hint: string | undefined): Promise<CandidateProfile> {
  if (hint) {
    const stem = path.basename(hint, path.extname(hint));
    const file = path.join(process.cwd(), "fixtures", "profiles", `${stem}.json`);
    try {
      const raw = await readFile(/*turbopackIgnore: true*/ file, "utf8");
      return finalize(CandidateProfileSchema.parse(JSON.parse(raw)));
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") {
        logEvent("extract", "fixture_invalid", { file, error: String(err) });
      }
    }
  }
  return finalize(profileFromFilename(hint));
}

export async function extractProfile(
  pdf: Uint8Array,
  opts?: { filenameHint?: string },
): Promise<CandidateProfile> {
  const client = getAnthropic();
  if (!client) return fixtureProfile(opts?.filenameHint);

  const data = Buffer.from(pdf).toString("base64");
  const messages: Anthropic.MessageParam[] = [
    {
      role: "user",
      content: [
        { type: "document", source: { type: "base64", media_type: "application/pdf", data } },
        { type: "text", text: `Extract this candidate profile by calling the ${TOOL_NAME} tool.` },
      ],
    },
  ];
  const tool: Anthropic.Tool = {
    name: TOOL_NAME,
    description: "Record the structured candidate profile extracted from the resume.",
    input_schema: profileJsonSchema(),
  };

  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await client.messages.create({
      model: CLAUDE_MODEL,
      max_tokens: 8000,
      system: SYSTEM,
      tools: [tool],
      // Forced tool_choice (type "tool"/"any") is rejected by claude-sonnet-5-5, so use auto and instruct via prompt.
      tool_choice: { type: "auto" },
      messages,
    });
    const block = res.content.find(
      (b): b is Anthropic.ToolUseBlock => b.type === "tool_use" && b.name === TOOL_NAME,
    );
    if (!block) {
      lastError = new Error("No record_profile tool call in response");
    } else {
      const parsed = CandidateProfileSchema.safeParse(block.input);
      if (parsed.success) return finalize(parsed.data);
      lastError = parsed.error;
    }
    logEvent("extract", "validation_failed", { attempt, error: String(lastError) });
  }
  throw new ExtractionError("Resume extraction failed validation after retry", lastError);
}
