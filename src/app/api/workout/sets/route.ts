import { withUser } from "@/lib/api";
import { requestZone } from "@/lib/health/requestZone";
import { logSet, pastSession } from "@/lib/health/workout";
import { personIn, today, workoutFor } from "../shared";

export const dynamic = "force-dynamic";

/**
 * Logs one set by touch into the open session, for yourself or with `?who=` your partner. `id` is what an undo should remove.
 * With `sessionId` the set goes into that finished session instead (a set missed at the time), and the session stays finished.
 */
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  return withUser(async (user) => {
    const person = await personIn(user, req);
    const past = typeof body.sessionId === "number" ? await pastSession(person, await today(), await requestZone(), { sessionId: body.sessionId }) : undefined;
    const id = await logSet(person, body, { source: "touch", enteredBy: user, pastSessionId: past });
    return { id, workout: await workoutFor(person, req) };
  });
}
