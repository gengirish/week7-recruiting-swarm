import { auth } from "@clerk/nextjs/server";
import { E2E_RECRUITER_ID } from "@/lib/env";

/** Current recruiter's Clerk user id, or null. Returns a fixed id when E2E_BYPASS_CLERK=1. */
export async function getRecruiterId(): Promise<string | null> {
  if (process.env.E2E_BYPASS_CLERK === "1") return E2E_RECRUITER_ID;
  const { userId } = await auth();
  return userId ?? null;
}
