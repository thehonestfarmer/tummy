import { NextResponse } from "next/server";
import { withUser } from "@/lib/api";
import { getLibrary } from "@/lib/health/foods";
import { isStoredPhotoUrl } from "@/lib/health/photos";
import { readShopItems } from "@/lib/health/quicklog";
import { readShoppingPhoto } from "@/lib/health/vision";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * A photo taken at the fridge (§5.10): a receipt or the groceries come back
 * as rows for the shopping card, matched the same way a sentence is. A
 * close-up of one nutrition label is not a list, and the answer says so: the
 * phone then treats the photo as a new food to read.
 */
export async function POST(req: Request) {
  const { image, card } = (await req.json().catch(() => ({}))) as { image?: unknown; card?: unknown };
  if (typeof image !== "string" || !isStoredPhotoUrl(image)) {
    return NextResponse.json({ error: "a stored food photo is required" }, { status: 400 });
  }
  const onCard = Array.isArray(card) ? card.filter((n): n is number => typeof n === "number") : [];
  return withUser(async (user) => {
    const have = (await getLibrary()).foods.map((f) => f.name);
    const read = await readShoppingPhoto(image, have);
    if (read.kind !== "shopping" || !read.items.length) return { kind: read.kind === "shopping" ? "other" : read.kind };
    return readShopItems(
      user,
      read.items.map((i) => ({ ...i, who: "me" as const })),
      onCard,
    );
  });
}
