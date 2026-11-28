import { withUser } from "@/lib/api";
import { changeFridge, getFridge, type FridgeKind } from "@/lib/health/fridge";

export const dynamic = "force-dynamic";

export async function GET() {
  return withUser(() => getFridge());
}

const KINDS: FridgeKind[] = ["stocked", "set", "finished", "discarded"];

/**
 * Stock a food, or correct what's left of it. `items` stocks a whole
 * shopping card at once. Returns the fridge as it now stands.
 */
export async function POST(req: Request) {
  const { foodId, kind, grams, items } = (await req.json().catch(() => ({}))) as { foodId?: unknown; kind?: unknown; grams?: unknown; items?: unknown };
  return withUser(async (user) => {
    if (Array.isArray(items)) {
      const rows = items as { foodId?: unknown; grams?: unknown }[];
      if (!rows.length || rows.length > 60 || !rows.every((r) => typeof r.foodId === "number")) throw new Error("Nothing to put in.");
      for (const r of rows) await changeFridge(user, { foodId: r.foodId as number, kind: "stocked", grams: Number(r.grams) });
      return getFridge();
    }
    if (typeof foodId !== "number") throw new Error("Which food?");
    if (!KINDS.includes(kind as FridgeKind)) throw new Error("Unknown action.");
    await changeFridge(user, { foodId, kind: kind as FridgeKind, grams: grams === undefined ? undefined : Number(grams) });
    return getFridge();
  });
}
