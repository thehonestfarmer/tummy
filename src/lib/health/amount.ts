/*
 * Grams from what was said (healthspec.md §5.5): "2", "a pack", "150 g",
 * against the food's own servings. Pure, so the server resolves a spoken
 * sentence with it and the meal card resolves a food picked by hand.
 */

export type Measured = { default_grams: number | null; servings: { label: string; grams: number }[] };

const GRAM_UNITS = new Set(["g", "gram", "grams", "ml"]);
const PACK_UNITS = new Set(["pack", "bag", "box", "packet", "carton", "bottle", "can", "tub", "袋"]);
const PIECE_UNITS = new Set(["piece", "pc", "slice", "stick", "ball", "bar", "sheet", "枚", "個", "本"]);

export type Amount = { grams: number } | { needsGrams: true };

/** Grams from what was said and the food's own servings. Never a guess beyond the food's default. */
export function resolveAmount(
  food: Measured,
  quantity: number | null,
  unit: string | null,
): Amount {
  const u = unit?.trim().toLowerCase() ?? null;
  const serving = (label: string) => food.servings.find((s) => s.label.toLowerCase() === label)?.grams ?? null;
  const q = quantity ?? 1;

  if (u && GRAM_UNITS.has(u) && quantity) return { grams: quantity };
  if (u === "kg" && quantity) return { grams: quantity * 1000 };
  if (u && serving(u)) return { grams: q * serving(u)! };
  if (u && PACK_UNITS.has(u)) {
    const pack = serving("pack");
    return pack ? { grams: q * pack } : { needsGrams: true };
  }
  // A bare count or a piece word is a count of pieces. A single-serve pack
  // (a yogurt cup, one umaibo) counts as a piece: its default amount is the
  // whole pack, so "an oikos" means one of them.
  if ((u === null && quantity !== null) || (u && PIECE_UNITS.has(u))) {
    const pack = serving("pack");
    const piece = serving("piece") ?? (pack && food.default_grams === pack ? pack : null);
    // "125 of rice", "100 of the chicken": a bare number that size was a weight, when there is
    // nothing to count in or counting would come to more than anyone eats or carries home.
    const weight = u === null && quantity !== null && quantity >= 20;
    if (piece && !(weight && q * piece > 1500)) return { grams: q * piece };
    if (weight) return { grams: quantity };
    return { needsGrams: true };
  }
  // A vague amount ("a bowl", "some") uses the food's own default (§5.5).
  return { grams: q * (food.default_grams ?? 100) };
}
