import { z } from "zod";
import { fail, ok, withErrors } from "@/lib/api";
import { getRecruiterId } from "@/lib/auth";
import { getCalendarStatus } from "@/lib/calendar";
import type { SettingsDTO } from "@/lib/dto";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

const isValidTimezone = (tz: string) => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

const SettingsInputSchema = z
  .object({
    timezone: z.string().refine(isValidTimezone, "Unknown IANA timezone"),
    workdayStartHour: z.number().int().min(0).max(23),
    workdayEndHour: z.number().int().min(1).max(24),
    interviewMinutes: z.number().int().min(5).max(240),
  })
  .refine((s) => s.workdayStartHour < s.workdayEndHour, "workdayStartHour must be before workdayEndHour");

async function buildDTO(recruiterId: string): Promise<SettingsDTO> {
  const s = await prisma.recruiterSettings.findUnique({ where: { recruiterId } });
  return {
    timezone: s?.timezone ?? "Asia/Kolkata",
    workdayStartHour: s?.workdayStartHour ?? 10,
    workdayEndHour: s?.workdayEndHour ?? 18,
    interviewMinutes: s?.interviewMinutes ?? 30,
    calendar: await getCalendarStatus(recruiterId),
  };
}

export const GET = withErrors(async () => {
  const recruiterId = await getRecruiterId();
  if (!recruiterId) return fail("UNAUTHORIZED", "Unauthorized");
  return ok(await buildDTO(recruiterId));
});

export const PUT = withErrors(async (req: Request) => {
  const recruiterId = await getRecruiterId();
  if (!recruiterId) return fail("UNAUTHORIZED", "Unauthorized");
  const body = SettingsInputSchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return fail("VALIDATION_FAILED", body.error.issues.map((i) => i.message).join("; "), { details: body.error.issues });
  await prisma.recruiterSettings.upsert({
    where: { recruiterId },
    create: { recruiterId, ...body.data },
    update: body.data,
  });
  return ok(await buildDTO(recruiterId));
});
