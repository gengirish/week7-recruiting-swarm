import { fail, ok, withErrors } from "@/lib/api";
import { getRecruiterId } from "@/lib/auth";
import { getBilling } from "@/lib/billing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withErrors(async () => {
  const recruiterId = await getRecruiterId();
  if (!recruiterId) return fail("UNAUTHORIZED", "Unauthorized");
  return ok(await getBilling(recruiterId));
});
