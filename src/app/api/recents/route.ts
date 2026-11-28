import { withUser } from "@/lib/api";
import { recentFoods } from "@/lib/health/entries";
import { guessesFor } from "@/lib/health/guesses";
import { requestZone } from "@/lib/health/requestZone";

export const dynamic = "force-dynamic";

/** What the log sheet shows before you type: the likely foods for this hour, and what you had last of each food (§5.6). */
export async function GET() {
  const tz = await requestZone();
  return withUser(async (user) => {
    const [guesses, recents] = await Promise.all([guessesFor(user, tz), recentFoods(user)]);
    return { guesses, recents };
  });
}
