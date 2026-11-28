import type { FoodView } from "@/lib/health/foods";
import { resolveAmount } from "@/lib/health/amount";
import { fmt, plural } from "./fields";

/*
 * A row of the meal card (healthspec.md §5.6): one food and what each of
 * you had of it, in grams. The unit is only how the row is shown and
 * stepped; a food counted by the pack has no other.
 */

export type CardRow = {
  food: FoodView;
  /** Grams for you and for your partner; 0 for whoever had none. */
  mine: number;
  theirs: number;
  /** Index into the food's servings, or their count for plain grams. */
  unit: number;
  /** The amount is the food's usual one, not one that was said or chosen: worth a look. */
  assumed: boolean;
};

export const round = (n: number) => Math.round(n * 10) / 10;

const halves = (grams: number, each: number) => Math.abs((grams / each) * 2 - Math.round((grams / each) * 2)) < 0.02;

/** The first unit when both amounts come to whole or half ones of it; grams otherwise. */
export function unitFor(food: FoodView, mine: number, theirs: number): number {
  const first = food.servings[0];
  if (!first || !(first.grams > 0)) return food.servings.length;
  if (food.countedOnly) return 0;
  return halves(mine, first.grams) && halves(theirs, first.grams) ? 0 : food.servings.length;
}

export const rowOf = (food: FoodView, mine: number, theirs: number, assumed = false): CardRow => ({
  food,
  mine: round(mine),
  theirs: round(theirs),
  unit: unitFor(food, mine, theirs),
  assumed,
});

/** One person's usual amount of a food, in grams: one of its unit, or its default weight. */
export const usual = (food: FoodView) => food.servings[0]?.grams ?? food.defaultGrams ?? 100;

/** Grams of one step of a unit, and of one of it. */
export const eachOf = (food: FoodView, unit: number) => food.servings[unit]?.grams ?? 1;

/** "180g", "2 packs", or a bare "2" for something counted by the piece. */
export function amountLabel(food: FoodView, unit: number, grams: number): string {
  const s = food.servings[unit];
  if (!s) return `${fmt(grams, 0)}g`;
  const n = round(grams / s.grams);
  return s.label === "piece" ? fmt(n) : `${fmt(n)} ${plural(s.label, n)}`;
}

/** Grams for what a sentence said of a food ("2", "a pack"), or the usual amount when it can't be counted. */
export function saidAmount(food: FoodView, quantity: number | null, unit: string | null): { grams: number; assumed: boolean } {
  const amount = resolveAmount({ default_grams: food.defaultGrams, servings: food.servings }, quantity, unit);
  return "needsGrams" in amount ? { grams: usual(food), assumed: true } : { grams: amount.grams, assumed: false };
}
