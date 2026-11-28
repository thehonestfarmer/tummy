"use client";

import { useState } from "react";
import type { EntryView, HealthDayView } from "@/lib/health/entries";
import { EntryLine } from "./EntryLine";
import { EntrySheet } from "./EntrySheet";
import { useHealthDay } from "./HealthDay";
import { NextCard } from "./NextCard";
import { SaveMealSheet } from "./SaveMealSheet";
import { SwipeRow } from "./SwipeRow";
import { fmt, plural } from "./fields";

type Meal = { key: string; name: string; entries: EntryView[] };

/** Which meal an hour belongs to. A guess from the clock, and only a label: nothing is stored by meal. */
const mealAt = (hour: number) =>
  hour < 4 ? "Late night" : hour < 11 ? "Breakfast" : hour < 15 ? "Lunch" : hour < 17 ? "Snack" : hour < 22 ? "Dinner" : "Late night";

/** The day's entries, newest first, as the meals they fall into. */
function byMeal(entries: EntryView[]): Meal[] {
  const meals: Meal[] = [];
  for (const e of entries) {
    const name = mealAt(e.hour);
    const last = meals[meals.length - 1];
    if (last && last.name === name) last.entries.push(e);
    else meals.push({ key: `${name}-${e.id}`, name, entries: [e] });
  }
  return meals;
}

/** "2 yogurt packs, banana, rice": what a meal was, on one line, each food once. */
function summary(entries: EntryView[]): string {
  const seen = new Map<string, { n: number; label: string | null }>();
  for (const e of [...entries].reverse()) {
    const have = seen.get(e.name);
    if (have) have.n += e.count?.n ?? 0;
    else seen.set(e.name, { n: e.count?.n ?? 0, label: e.count?.label ?? null });
  }
  return [...seen].map(([name, c]) => (c.label && c.n > 1 ? `${fmt(c.n)} ${name} ${plural(c.label, c.n)}` : name)).join(", ");
}

/**
 * Home (§8): the one next thing, then what you've eaten on the day on show
 * as a line a meal. A meal opens to its entries, where each can be changed,
 * swiped away, or the lot saved as a meal to log again. The numbers sit
 * above and the box food goes in through is docked below.
 */
export function HealthToday() {
  const { day, date, setDay, toast } = useHealthDay();
  // The one row slid open to show Remove, if any.
  const [swiped, setSwiped] = useState<number | null>(null);
  const [editing, setEditing] = useState<EntryView | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [saving, setSaving] = useState<EntryView[] | null>(null);
  const meals = byMeal(day.me.entries);

  /** Swiped away (§5.4). The swipe and the tap on the bin are the two steps; there is no third. */
  async function remove(entry: EntryView) {
    setSwiped(null);
    try {
      const res = await fetch(`/api/entries/${entry.id}`, { method: "DELETE" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Couldn't remove that");
      setDay(json as HealthDayView);
      toast({ text: `Removed ${entry.name}` });
      return true;
    } catch (err) {
      toast({ text: err instanceof Error ? err.message : "Couldn't remove that" });
      return false;
    }
  }

  return (
    <div className="flex flex-col gap-5 px-5 pt-4 pb-6">
      <NextCard />

      <section aria-label={date === null ? "Eaten today" : "Eaten that day"}>
        <h2 className="text-[0.8rem] font-normal text-ink-dim">{date === null ? "Eaten today" : "Eaten that day"}</h2>
        {meals.length ? (
          <ul>
            {meals.map((m) => {
              const kcal = m.entries.reduce((n, e) => n + e.macros.kcal, 0);
              const shown = open === m.key;
              return (
                <li key={m.key} className="border-b border-hairline">
                  <button aria-expanded={shown} onClick={() => setOpen(shown ? null : m.key)} className="flex min-h-[3.75rem] w-full items-center gap-3 py-2 text-left">
                    <span className="min-w-0 flex-1">
                      <span className="block text-[1.05rem]">{m.name}</span>
                      {shown ? null : <span className="block truncate text-[0.85rem] text-ink-dim">{summary(m.entries)}</span>}
                    </span>
                    <span className="shrink-0 text-[0.95rem] tabular-nums text-ink-dim">{Math.round(kcal).toLocaleString("en-US")}</span>
                  </button>
                  {shown ? (
                    <ul className="pb-1">
                      {m.entries.map((e) => (
                        <li key={e.id} className="border-t border-hairline">
                          <SwipeRow
                            open={swiped === e.id}
                            onOpenChange={(o) => setSwiped(o ? e.id : null)}
                            onTap={() => setEditing(e)}
                            onRemove={() => remove(e)}
                            label={`Remove ${e.name}`}
                          >
                            <button className="flex w-full items-center gap-3 py-3 text-left">
                              <EntryLine entry={e} />
                            </button>
                          </SwipeRow>
                        </li>
                      ))}
                      <li className="border-t border-hairline">
                        <button onClick={() => setSaving(m.entries)} className="h-11 text-[0.85rem] text-ink-dim underline decoration-hairline-strong underline-offset-4">
                          Save this as a meal
                        </button>
                      </li>
                    </ul>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="pt-2 text-[1rem] leading-relaxed text-ink-dim">{date === null ? "Nothing yet." : "Nothing logged that day."}</p>
        )}
      </section>

      {editing ? <EntrySheet entry={editing} onClose={() => setEditing(null)} /> : null}
      {saving ? <SaveMealSheet entries={saving} onClose={() => setSaving(null)} onSaved={() => setSaving(null)} /> : null}
    </div>
  );
}
