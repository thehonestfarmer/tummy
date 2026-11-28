import "server-only";
import { sql } from "../db";
import type { User } from "../auth";
import { listMeals } from "./meals";

/*
 * What you are likely to be logging right now (healthspec.md §5.6): the
 * foods you have had around this time of day over the last four weeks, with
 * the amounts from the last time. Worked out from the log with plain rules.
 * No model is asked, so the sheet opens with them already there.
 */

export type GuessRow = { foodId: number; grams: number; partnerGrams: number };

export type Guess = {
  /** A saved meal's name, or null for a single food, which is named by its row. */
  title: string | null;
  rows: GuessRow[];
};

const WINDOW_HOURS = 2;
const DAYS = 28;
const MOST = 4;

type Had = { food_id: number; grams: number; partner_grams: number; local_date: string; hour: number; created_at: Date };

export async function guessesFor(me: User, tz: string, now = new Date()): Promise<Guess[]> {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hourCycle: "h23" }).format(now));
  const [had, meals] = await Promise.all([
    sql<Had[]>`
      select e.food_id, e.grams, e.local_date::text as local_date, e.created_at,
             extract(hour from e.logged_at at time zone e.tz)::int as hour,
             -- Logged for both of you at once: the same food, the other person, the same moment.
             coalesce((select sum(p.grams) from food_entries p
                       where p.food_id = e.food_id and p.user_id <> e.user_id
                         and abs(extract(epoch from p.created_at - e.created_at)) < 2), 0)::float8 as partner_grams
      from food_entries e join foods f on f.id = e.food_id and f.status = 'confirmed'
      where e.user_id = ${me.id} and e.logged_at > now() - make_interval(days => ${DAYS})
      order by e.created_at desc`,
    listMeals(),
  ]);

  /** Foods by how many days they were had, newest amount kept. */
  const rank = (rows: Had[]) => {
    const seen = new Map<number, { days: Set<string>; last: Had }>();
    for (const r of rows) {
      const s = seen.get(r.food_id) ?? { days: new Set<string>(), last: r };
      s.days.add(r.local_date);
      seen.set(r.food_id, s);
    }
    return [...seen.values()].sort((a, b) => b.days.size - a.days.size || b.last.created_at.getTime() - a.last.created_at.getTime());
  };
  const near = rank(had.filter((r) => Math.abs(r.hour - hour) <= WINDOW_HOURS));
  const nearIds = new Set(near.map((n) => n.last.food_id));

  const guesses: Guess[] = [];
  const covered = new Set<number>();
  // One saved meal, when everything in it is something you have around now.
  const meal = meals
    .filter((m) => m.items.length > 1 && m.items.every((i) => nearIds.has(i.foodId)))
    .sort((a, b) => b.items.length - a.items.length)[0];
  if (meal) {
    guesses.push({ title: meal.name, rows: meal.items.map((i) => ({ foodId: i.foodId, grams: i.grams, partnerGrams: meal.shared ? i.grams : 0 })) });
    for (const i of meal.items) covered.add(i.foodId);
  }
  // Then this hour's foods, and with too few of those, whatever was had most recently.
  for (const n of [...near, ...rank(had)]) {
    if (guesses.length >= MOST) break;
    if (covered.has(n.last.food_id)) continue;
    covered.add(n.last.food_id);
    guesses.push({ title: null, rows: [{ foodId: n.last.food_id, grams: n.last.grams, partnerGrams: n.last.partner_grams }] });
  }
  return guesses;
}
