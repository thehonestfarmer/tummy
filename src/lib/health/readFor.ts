import type { ReadFor } from "./quicklog";

/** What the phone says about the card a sentence is for: the foods on it, and whether it is the shopping card. */
export function cardFor(card: unknown, shop: unknown): ReadFor {
  let ids: unknown = card;
  if (typeof card === "string") {
    try {
      ids = JSON.parse(card);
    } catch {
      ids = [];
    }
  }
  return { card: Array.isArray(ids) ? ids.filter((n): n is number => typeof n === "number") : [], shop: shop === true || shop === "1" };
}
