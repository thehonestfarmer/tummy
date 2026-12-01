import { withUser } from "@/lib/api";
import { finishWorkout, noteSession, startWorkout } from "@/lib/health/workout";
import { personIn, today, workoutFor } from "./shared";

export const dynamic = "force-dynamic";

/** A workout: the session its person is in, and what Start workout would offer (§7.4). Yours, or with `?who=` your partner's. */
export async function GET(req: Request) {
  return withUser(async (user) => workoutFor(await personIn(user, req), req));
}

/** `start` (with a plan of that person's, or none) begins a session or joins the open one; `finish` is their Finish; `note` rewrites the rating and note on a past session. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { action?: unknown; planId?: unknown; sessionId?: unknown; rating?: unknown; note?: unknown };
  const date = await today();
  return withUser(async (user) => {
    const person = await personIn(user, req);
    if (body.action === "start") await startWorkout(person, date, typeof body.planId === "number" ? body.planId : null);
    else if (body.action === "finish") await finishWorkout(person, { rating: body.rating, note: body.note });
    else if (body.action === "note" && typeof body.sessionId === "number") await noteSession(person, body.sessionId, { rating: body.rating ?? null, note: body.note ?? null });
    else throw new Error("Unknown action.");
    return workoutFor(person, req);
  });
}
