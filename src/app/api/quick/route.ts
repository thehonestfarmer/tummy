import { withUser } from "@/lib/api";
import { readMeal } from "@/lib/health/quicklog";
import { requestZone } from "@/lib/health/requestZone";

export const dynamic = "force-dynamic";

/**
 * A typed sentence, read for the meal card (§5.6): "two eggs and rice,
 * shared the chicken with Bunny" comes back as rows, and nothing is logged
 * until the card's button is pressed.
 */
export async function POST(req: Request) {
  const { text } = (await req.json().catch(() => ({}))) as { text?: unknown };
  const tz = await requestZone();
  return withUser((user) => readMeal(user, typeof text === "string" ? text : "", { tz, source: "touch" }));
}
