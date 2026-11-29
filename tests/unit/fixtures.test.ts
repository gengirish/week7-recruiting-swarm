import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "fs";
import { join, resolve } from "path";
import { z } from "zod";
import { CandidateProfileSchema } from "@/lib/types";

const ROOT = resolve(__dirname, "..", "..");
const PROFILES = join(ROOT, "fixtures", "profiles");
const RESUMES = join(ROOT, "fixtures", "resumes");

const JobFixtureSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  description: z.string().min(200),
  requiredSkills: z.array(z.string().min(1)).min(1),
  minYears: z.number().int().min(0),
});

const profileFiles = readdirSync(PROFILES).filter((f) => f.endsWith(".json"));

describe("fixtures", () => {
  it("has six profiles", () => {
    expect(profileFiles.length).toBe(6);
  });

  describe.each(profileFiles)("profile %s", (file) => {
    const stem = file.replace(/\.json$/, "");
    const raw = JSON.parse(readFileSync(join(PROFILES, file), "utf8"));

    it("validates against CandidateProfileSchema", () => {
      expect(CandidateProfileSchema.safeParse(raw).success).toBe(true);
    });

    it("uses a fake contact address", () => {
      expect(raw.email).toMatch(/@example\.com$/);
    });

    it("has a matching PDF", () => {
      const pdf = join(RESUMES, `${stem}.pdf`);
      expect(existsSync(pdf)).toBe(true);
      expect(statSync(pdf).size).toBeGreaterThan(1024);
      expect(readFileSync(pdf).subarray(0, 4).toString("latin1")).toBe("%PDF");
    });
  });

  it("jobs.json has a valid shape", () => {
    const jobs = z.array(JobFixtureSchema).parse(JSON.parse(readFileSync(join(ROOT, "fixtures", "jobs.json"), "utf8")));
    expect(jobs.map((j) => j.id)).toEqual(["seed_job_fullstack", "seed_job_data"]);
  });
});
