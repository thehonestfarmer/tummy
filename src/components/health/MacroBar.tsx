"use client";

import { useEffect, useState } from "react";
import type { Macros } from "@/lib/health/reading";
import type { DaySide, HealthDayView } from "@/lib/health/entries";
import { formatDay } from "@/lib/health/zone";
import { EntryLine } from "./EntryLine";
import { useHealthDay } from "./HealthDay";
import { Sheet } from "./Sheet";
import { fmt } from "./fields";

const MACROS: { key: keyof Macros; label: string }[] = [
  { key: "protein_g", label: "Protein" },
  { key: "fat_g", label: "Fat" },
  { key: "carbs_g", label: "Carbs" },
];

const whole = (n: number) => Math.round(n).toLocaleString("en-US");

export const colorOf = (slug: DaySide["slug"]) => (slug === "bunny" ? "var(--bunny)" : "var(--bear)");

/** How far along, as a width. Over the target is a full bar; the number says by how much (§8). */
const filled = (have: number, want: number | null) =>
  want && want > 0 ? `${Math.min(100, Math.max(0, (have / want) * 100))}%` : "0%";

function Bar({ have, want, color, className }: { have: number; want: number | null; color: string; className: string }) {
  return (
    <div aria-hidden className={`overflow-hidden rounded-full bg-hairline ${className}`}>
      {/* The one piece of motion on the screen: a log landing is seen before it is read. */}
      <div className="h-full rounded-full transition-[width] duration-500 ease-out" style={{ width: filled(have, want), background: color }} />
    </div>
  );
}

/** "52g left", or "8g over": the amount that matters, whichever side of the target it is on. */
function remaining(have: number, want: number | null): { amount: string; word: string } {
  if (want === null) return { amount: whole(have), word: "eaten" };
  const left = want - have;
  return left >= 0 ? { amount: whole(left), word: "left" } : { amount: whole(-left), word: "over" };
}

/**
 * The macro display on Home (§8): calories left as the one large number over
 * a bar, then a single line: protein left, and your partner's day. Touching
 * the number opens the rest (fat, carbs, and how the target is made up) for
 * the times it is wanted. Going over is a full bar and a number, not a
 * warning colour.
 */
export function MacroDisplay() {
  const { day } = useHealthDay();
  const [all, setAll] = useState(false);
  const [partner, setPartner] = useState(false);
  const { totals, target, slug, runs } = day.me;
  const color = colorOf(slug);
  const kcal = remaining(totals.kcal, target?.kcal ?? null);
  const protein = remaining(totals.protein_g, target?.protein_g ?? null);
  const theirs = remaining(day.partner.totals.kcal, day.partner.target?.kcal ?? null);
  const ran = runs.reduce((n, r) => n + r.added, 0);
  return (
    <section aria-label="Your macros" className="flex flex-col gap-3 border-b border-hairline px-5 pt-1 pb-3.5">
      <button aria-expanded={all} aria-label={`${kcal.amount} kcal ${kcal.word}. ${all ? "Hide" : "Show"} fat and carbs`} onClick={() => setAll(!all)} className="flex items-baseline gap-2.5 text-left">
        <span className="text-[3.5rem] leading-none font-bold tracking-tight tabular-nums">{kcal.amount}</span>
        <span className="text-[1rem] text-ink-dim">kcal {kcal.word}</span>
      </button>
      <Bar have={totals.kcal} want={target?.kcal ?? null} color={color} className="h-2.5" />
      {all ? (
        <>
          <div className="grid grid-cols-3 gap-4 pt-1">
            {MACROS.map(({ key, label }) => {
              const r = remaining(totals[key], target?.[key] ?? null);
              return (
                <div key={key} className="flex min-w-0 flex-col gap-1.5">
                  <div className="flex items-baseline justify-between">
                    <span className="text-[0.8rem] text-ink-dim">{label}</span>
                    {target ? <span className="text-[0.75rem] tabular-nums text-ink-dim">/{whole(target[key])}</span> : null}
                  </div>
                  <span className="truncate text-[1.25rem] leading-none font-semibold tabular-nums">
                    {r.amount}g <span className="text-[0.75rem] font-normal text-ink-dim">{r.word}</span>
                  </span>
                  <Bar have={totals[key]} want={target?.[key] ?? null} color={color} className="h-[5px]" />
                </div>
              );
            })}
          </div>
          {target ? (
            <p className="text-[0.8rem] tabular-nums text-ink-dim">
              {whole(totals.kcal)} of {whole(target.kcal)} kcal eaten
              {/* The target already holds the run; this says why it is higher today (§7.6). */}
              {ran ? ` · run +${whole(ran)}` : ""}
            </p>
          ) : null}
        </>
      ) : null}
      <div className="flex items-center gap-3 text-[0.95rem]">
        <span className="min-w-0 flex-1 truncate tabular-nums">
          {all ? "" : `Protein ${protein.amount}g ${protein.word}`}
        </span>
        <button onClick={() => setPartner(true)} className="-my-2 flex h-11 shrink-0 items-center gap-1.5 tabular-nums text-ink-dim">
          <span aria-hidden className="h-2 w-2 rounded-full" style={{ background: colorOf(day.partner.slug) }} />
          {day.partner.displayName} · {theirs.amount} kcal {theirs.word}
        </button>
      </div>
      {partner ? <PartnerSheet date={day.date} onClose={() => setPartner(false)} /> : null}
    </section>
  );
}

/** Your partner's day, to look at and nothing more (§1, idea 8): their line, their macros, what they ate. */
function PartnerSheet({ date, onClose }: { date: string; onClose: () => void }) {
  const [theirs, setTheirs] = useState<HealthDayView["me"] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    fetch(`/api/day?who=partner&date=${date}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((json: HealthDayView) => live && setTheirs(json.me))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [date]);

  return (
    <Sheet onClose={onClose}>
      {theirs ? (
        <>
          <SideLine side={theirs} />
          <p className="pt-2 text-[0.85rem] tabular-nums text-ink-dim">
            {formatDay(date)} · protein {fmt(theirs.totals.protein_g, 0)}
            {theirs.target ? `/${fmt(theirs.target.protein_g, 0)}` : ""}g · fat {fmt(theirs.totals.fat_g, 0)}
            {theirs.target ? `/${fmt(theirs.target.fat_g, 0)}` : ""}g · carbs {fmt(theirs.totals.carbs_g, 0)}
            {theirs.target ? `/${fmt(theirs.target.carbs_g, 0)}` : ""}g
          </p>
          {theirs.entries.length ? (
            <ul className="mt-2 min-h-0 flex-1 overflow-y-auto">
              {theirs.entries.map((e) => (
                <li key={e.id} className="flex items-center gap-3 border-b border-hairline py-2.5">
                  <EntryLine entry={e} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="pt-4 text-[1rem] text-ink-dim">Nothing logged.</p>
          )}
        </>
      ) : (
        <p className="py-3 text-[0.95rem] text-ink-dim">{failed ? "Couldn't load their day." : "…"}</p>
      )}
    </Sheet>
  );
}

/** The same numbers on one line, for every screen that isn't Home: there, but out of the way. */
export function MacroStrip() {
  const { day } = useHealthDay();
  const { totals, target, slug } = day.me;
  const kcal = remaining(totals.kcal, target?.kcal ?? null);
  return (
    <section aria-label="Your macros" className="flex flex-col gap-2 border-b border-hairline px-5 pt-1 pb-3">
      <div className="flex items-baseline justify-between gap-3 text-[0.85rem] text-ink-dim">
        <span>
          <span className="text-[1.05rem] font-bold tabular-nums text-ink">{kcal.amount}</span> kcal {kcal.word}
        </span>
        <span className="truncate tabular-nums">
          {MACROS.map(({ key, label }) => {
            const r = remaining(totals[key], target?.[key] ?? null);
            return `${label[0]} ${r.amount}g${r.word === "over" ? " over" : ""}`;
          }).join(" · ")}
        </span>
      </div>
      <Bar have={totals.kcal} want={target?.kcal ?? null} color={colorOf(slug)} className="h-[5px]" />
    </section>
  );
}

/** One side's day on one line, in their colour, at the top of your partner's day. */
function SideLine({ side }: { side: DaySide }) {
  const color = colorOf(side.slug);
  const kcal = remaining(side.totals.kcal, side.target?.kcal ?? null);
  return (
    <span className="flex w-full items-center gap-3 text-[0.9rem]">
      <span className="font-semibold" style={{ color }}>
        {side.displayName}
      </span>
      <Bar have={side.totals.kcal} want={side.target?.kcal ?? null} color={color} className="h-[5px] flex-1" />
      <span className="tabular-nums text-ink-dim">
        {kcal.amount} kcal {kcal.word}
      </span>
    </span>
  );
}
