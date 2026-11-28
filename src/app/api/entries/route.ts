import { withUser } from "@/lib/api";
import { getHealthDay, logEntry, logMeal, logShared } from "@/lib/health/entries";
import { requestZone } from "@/lib/health/requestZone";
import { dateIn, isDate } from "@/lib/health/zone";

export const dynamic = "force-dynamic";

/**
 * Logs a confirmed food by touch, and returns the day with it in: today, or
 * the past day named by `date` when adding something forgotten (§8). With
 * `partnerGrams`, it's a shared meal: the rest goes into your partner's day
 * (§5.7). With `items`, it's a whole meal card: every row goes in together.
 * `ids` is what an undo should remove.
 */
export async function POST(req: Request) {
  const { foodId, grams, partnerGrams, date, items, said } = (await req.json().catch(() => ({}))) as {
    items?: unknown;
    said?: unknown;
    foodId?: unknown;
    grams?: unknown;
    partnerGrams?: unknown;
    date?: unknown;
  };
  const tz = await requestZone();
  const localDate = isDate(date) ? date : undefined;
  const shown = localDate ?? dateIn(tz);
  return withUser(async (user) => {
    if (Array.isArray(items)) {
      const rows = (items as { foodId?: unknown; grams?: unknown; partnerGrams?: unknown }[]).map((i) => {
        if (typeof i?.foodId !== "number") throw new Error("Which food?");
        return { foodId: i.foodId, grams: Number(i.grams) || 0, partnerGrams: Number(i.partnerGrams) || 0 };
      });
      const { ids, kcal } = await logMeal(user, rows, {
        source: "touch",
        tz,
        localDate,
        inputText: typeof said === "string" ? said.slice(0, 500) : null,
      });
      return { ids, kcal, day: await getHealthDay(user, shown) };
    }
    if (typeof foodId !== "number") throw new Error("Which food?");
    if (partnerGrams !== undefined && partnerGrams !== null) {
      const { mine, theirs } = await logShared(user, {
        foodId,
        myGrams: Number(grams) || 0,
        partnerGrams: Number(partnerGrams) || 0,
        source: "touch",
        tz,
        localDate,
      });
      const entry = mine ?? theirs;
      if (!entry) throw new Error("That amount doesn't look right.");
      return { entry, ids: mine ? [mine.id] : [], day: await getHealthDay(user, shown) };
    }
    const entry = await logEntry(user, user.id, { foodId, grams: Number(grams), source: "touch", tz, localDate });
    return { entry, ids: [entry.id], day: await getHealthDay(user, shown) };
  });
}
