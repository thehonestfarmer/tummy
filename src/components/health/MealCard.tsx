"use client";

import { useState } from "react";
import type { DaySide } from "@/lib/health/entries";
import { NOTHING, of, plus } from "@/lib/health/fit";
import type { ReadUnknown } from "@/lib/health/quicklog";
import type { Macros } from "@/lib/health/reading";
import { useHealthDay } from "./HealthDay";
import { colorOf } from "./MacroBar";
import { amountLabel, eachOf, round, type CardRow } from "./card";
import { fmt, plural } from "./fields";

const thousands = (n: number) => Math.round(n).toLocaleString("en-US");

/**
 * The meal card (healthspec.md §5.6): whatever was typed, said, tapped or
 * photographed, as one row per food. A row shows your amount, and your
 * partner's when they had some; tapping it opens the row to change either.
 * Below the rows is what the day has left for each of you once this is in.
 * Nothing is logged until the button.
 */
export function MealCard({
  said,
  rows,
  onRows,
  unknown,
  onPick,
  onLookUp,
  onSkip,
  left,
  open,
  onOpen,
  shop = false,
}: {
  /** The sentence the rows came from, when there was one. */
  said: string | null;
  rows: CardRow[];
  onRows: (rows: CardRow[]) => void;
  unknown: ReadUnknown[];
  onPick: (item: ReadUnknown, pick: { foodId: number } | { tableId: number }) => void;
  onLookUp: (item: ReadUnknown) => void;
  onSkip: (item: ReadUnknown) => void;
  /** Grams of a food in the fridge, for the foods that are in it. */
  left: (foodId: number) => number | null;
  /** The food whose row is open. */
  open: number | null;
  onOpen: (foodId: number | null) => void;
  /** The shopping card (§5.10): each row is how much was bought, with nobody's day in it. */
  shop?: boolean;
}) {
  const { day } = useHealthDay();
  const set = (row: CardRow) => onRows(rows.map((r) => (r.food.id === row.food.id ? { ...row, assumed: false } : r)));
  const mine = rows.reduce((sum, r) => plus(sum, of(r.food.per100, r.mine)), NOTHING);
  const theirs = rows.reduce((sum, r) => plus(sum, of(r.food.per100, r.theirs)), NOTHING);
  const shared = rows.some((r) => r.theirs > 0);
  const forMe = rows.some((r) => r.mine > 0);

  return (
    <div className="flex flex-col gap-5">
      {said ? <p className="text-[0.95rem] leading-snug text-ink-dim">&ldquo;{said}&rdquo;</p> : null}

      <ul className="overflow-hidden rounded-2xl border border-hairline-strong bg-ground-raised">
        {rows.map((r) =>
          open === r.food.id ? (
            <li key={r.food.id} className="border-b border-hairline last:border-b-0" style={{ background: "color-mix(in srgb, var(--ground-raised) 80%, var(--hairline-strong))" }}>
              <RowEditor row={r} left={left(r.food.id)} shop={shop} onRow={set} onRemove={() => onRows(rows.filter((x) => x.food.id !== r.food.id))} onClose={() => onOpen(null)} />
            </li>
          ) : (
            <li key={r.food.id} className="border-b border-hairline last:border-b-0">
              <button onClick={() => onOpen(r.food.id)} className="flex min-h-[3.75rem] w-full items-center gap-3 px-4 py-3 text-left">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[1.05rem] font-semibold">{r.food.name}</span>
                  {r.theirs > 0 ? (
                    <span className="flex items-center gap-1.5 pt-0.5 text-[0.85rem] text-ink-dim">
                      <span aria-hidden className="h-2 w-2 rounded-full" style={{ background: colorOf(day.partner.slug) }} />
                      {day.partner.displayName} {amountLabel(r.food, r.unit, r.theirs)}
                    </span>
                  ) : r.assumed ? (
                    <span className="block pt-0.5 text-[0.85rem] text-ink-dim">The usual amount. Tap to change.</span>
                  ) : null}
                </span>
                <span className="shrink-0 text-[1.25rem] font-bold tabular-nums">{r.mine > 0 ? amountLabel(r.food, r.unit, r.mine) : "none"}</span>
              </button>
            </li>
          ),
        )}
        {unknown.map((u, i) => (
          <li key={`u${i}`} className="border-b border-hairline px-4 py-3 last:border-b-0">
            <p className="text-[1rem]">
              {u.reason === "draft"
                ? `${u.candidates[0]?.name ?? u.phrase} is still waiting in Review.`
                : u.candidates.length || u.table.length
                  ? `Which “${u.phrase}”?`
                  : `“${u.phrase}” isn’t one of your foods.`}
            </p>
            <div className="flex flex-wrap gap-2 pt-2">
              {u.reason === "draft"
                ? null
                : [
                    ...u.candidates.map((c) => ({ key: `f${c.id}`, name: c.name, pick: { foodId: c.id } })),
                    ...u.table.map((t) => ({ key: `t${t.id}`, name: t.name, pick: { tableId: t.id } })),
                  ].map((c) => (
                    <button key={c.key} onClick={() => onPick(u, c.pick)} className="min-h-11 rounded-full border border-hairline-strong px-4 py-2 text-left text-[0.95rem] text-ink">
                      {c.name}
                    </button>
                  ))}
              {u.reason === "no_match" ? (
                <button onClick={() => onLookUp(u)} className="min-h-11 rounded-full border border-hairline px-4 text-[0.95rem] text-ink-dim">
                  Look it up
                </button>
              ) : null}
              <button onClick={() => onSkip(u)} className="min-h-11 rounded-full border border-hairline px-4 text-[0.95rem] text-ink-dim">
                Leave it out
              </button>
            </div>
          </li>
        ))}
      </ul>

      {rows.length && !shop ? (
        <div className="flex flex-col gap-4">
          <p className="text-[0.8rem] text-ink-dim">After this meal</p>
          {forMe || !shared ? <After name="You" side={day.me} adds={mine} /> : null}
          {shared ? <After name={day.partner.displayName} side={day.partner} adds={theirs} /> : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * What one person's day has left once this meal is in, and how much of the
 * day the meal is: the darker stretch of the bar is what was already eaten,
 * the lighter one this meal.
 */
function After({ name, side, adds }: { name: string; side: DaySide; adds: Macros }) {
  const color = colorOf(side.slug);
  const target = side.target;
  const left = target ? target.kcal - side.totals.kcal - adds.kcal : null;
  const protein = target ? target.protein_g - side.totals.protein_g - adds.protein_g : null;
  const share = (n: number) => (target && target.kcal > 0 ? Math.max(0, Math.min(100, (n / target.kcal) * 100)) : 0);
  const before = share(side.totals.kcal);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline gap-2">
        <span className="min-w-0 flex-1 truncate text-[0.95rem]">{name}</span>
        {left === null ? null : (
          <>
            <span className="text-[1.35rem] leading-none font-bold tabular-nums" style={{ color: left < 0 ? "#e0b572" : undefined }}>
              {thousands(Math.abs(left))}
            </span>
            <span className="text-[0.85rem] text-ink-dim">
              kcal {left < 0 ? "over" : "left"} · protein {fmt(Math.abs(protein ?? 0), 0)}g{(protein ?? 0) < 0 ? " over" : ""}
            </span>
          </>
        )}
      </div>
      {target ? (
        <div aria-hidden className="flex h-2.5 overflow-hidden rounded-full bg-hairline">
          <span style={{ width: `${before}%`, background: `color-mix(in srgb, ${color} 55%, var(--ground))` }} />
          <span style={{ width: `${Math.min(100 - before, share(adds.kcal))}%`, background: `color-mix(in srgb, ${color} 80%, white)` }} />
        </div>
      ) : null}
      <span className="text-[0.85rem] tabular-nums text-ink-dim">
        This meal adds {thousands(adds.kcal)} kcal · protein {fmt(adds.protein_g, 0)}g
      </span>
    </div>
  );
}

/** A row opened: each person's amount, the split between you, the unit, and the way out of the meal. */
function RowEditor({
  row,
  left,
  shop,
  onRow,
  onRemove,
  onClose,
}: {
  row: CardRow;
  left: number | null;
  shop: boolean;
  onRow: (row: CardRow) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const { day } = useHealthDay();
  const { food, unit } = row;
  const each = eachOf(food, unit);
  const serving = food.servings[unit] ?? null;
  const shared = row.theirs > 0;
  const total = round(row.mine + row.theirs);
  // One side's amount while it is being typed, so "1." or an emptied box survive.
  const [typing, setTyping] = useState<{ who: "mine" | "theirs"; text: string } | null>(null);
  const shown = (grams: number) => fmt(grams / each);
  const step = serving ? 0.5 : 5;
  const big = serving ? each : 10;
  const units = food.countedOnly ? [] : [...food.servings.map((s) => s.label), "g"];

  const type = (who: "mine" | "theirs", raw: string) => {
    setTyping({ who, text: raw });
    const n = Number(raw);
    const grams = raw !== "" && Number.isFinite(n) && n > 0 ? round(n * each) : 0;
    onRow({ ...row, [who]: grams });
  };
  /** More or less of it in all, kept in the proportion the split already has. */
  const nudge = (by: number) => {
    const next = Math.max(0, round(total + by));
    if (!shared || total <= 0) return onRow({ ...row, mine: next });
    const stepGrams = step * each;
    const m = Math.min(next, round(Math.round((next * (row.mine / total)) / stepGrams) * stepGrams));
    onRow({ ...row, mine: m, theirs: round(next - m) });
  };
  // Naming a unit ("egg", 50g), so this food can be counted rather than weighed (§5.6, By the piece).
  const [piece, setPiece] = useState<{ label: string; grams: string; busy: boolean; error: string | null } | null>(null);
  async function savePiece() {
    if (!piece) return;
    const label = piece.label.trim();
    const weight = Number(piece.grams);
    if (!label || !(weight > 0)) return setPiece({ ...piece, error: "Say what one is called and how many grams it weighs." });
    setPiece({ ...piece, busy: true, error: null });
    try {
      const res = await fetch(`/api/foods/${food.id}/servings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label, grams: weight }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error((json as { error?: string }).error ?? "Couldn't save that");
      const next = json as CardRow["food"];
      const at = next.servings.findIndex((x) => x.label.toLowerCase() === label.toLowerCase());
      // Counted in it from here on: one each to start from.
      onRow({ ...row, food: next, unit: at < 0 ? next.servings.length : at, mine: weight, theirs: shared ? weight : 0 });
      setPiece(null);
    } catch (err) {
      setPiece({ ...piece, busy: false, error: err instanceof Error ? err.message : "Couldn't save that" });
    }
  }
  const pct = total > 0 ? (row.mine / total) * 100 : 50;
  const pill = "h-11 shrink-0 rounded-full border px-3.5 text-[0.9rem]";

  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex items-center gap-2">
        <button onClick={onClose} className="min-w-0 flex-1 truncate text-left text-[1.05rem] font-semibold">
          {food.name}
        </button>
        {shop ? null : (
          <button
            onClick={() => onRow(shared ? { ...row, theirs: 0 } : { ...row, theirs: row.mine || round(each) })}
            className={`${pill} border-hairline-strong text-ink`}
          >
            {shared ? "Only me" : `With ${day.partner.displayName}`}
          </button>
        )}
        <button aria-label={`Take ${food.name} off the card`} onClick={onRemove} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-hairline-strong text-ink">
          <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>

      <div className="flex items-end justify-between gap-3">
        {(
          [
            ["mine", shop ? "Bought" : "You", row.mine, "items-start"],
            ["theirs", day.partner.displayName, row.theirs, "items-end"],
          ] as const
        )
          .filter(([who]) => who === "mine" || shared)
          .map(([who, name, grams, side]) => {
            const text = typing?.who === who ? typing.text : shown(grams);
            return (
              <label key={who} className={`flex min-w-0 flex-col ${side}`}>
                <span className="text-[0.85rem] text-ink-dim">{name}</span>
                <span className="flex items-baseline gap-1 border-b border-dashed border-ink-faint">
                  <input
                    aria-label={`Amount for ${name}`}
                    inputMode="decimal"
                    value={text}
                    onFocus={(e) => {
                      setTyping({ who, text: shown(grams) });
                      e.target.select();
                    }}
                    onChange={(e) => type(who, e.target.value.replace(/[^\d.,]/g, "").replace(",", "."))}
                    onBlur={() => setTyping(null)}
                    className="min-w-0 bg-transparent text-[1.9rem] leading-tight font-bold tabular-nums text-ink focus:outline-none"
                    style={{ width: `${Math.max(2, text.length) + 0.3}ch` }}
                  />
                  <span className="text-[0.95rem] text-ink-dim">{serving ? plural(serving.label, grams / each) : "g"}</span>
                </span>
              </label>
            );
          })}
        {shared ? null : (
          <div className="flex gap-2">
            <button aria-label="Less" onClick={() => nudge(-big)} className="h-11 w-11 rounded-full border border-hairline-strong text-[1.3rem] text-ink">
              −
            </button>
            <button aria-label="More" onClick={() => nudge(big)} className="h-11 w-11 rounded-full border border-hairline-strong text-[1.3rem] text-ink">
              +
            </button>
          </div>
        )}
      </div>

      {shared ? (
        <div className="relative mx-4 flex h-11 items-center">
          <div aria-hidden className="flex h-2 w-full gap-0.5">
            <span className="rounded-l-full" style={{ width: `${pct}%`, background: colorOf(day.me.slug) }} />
            <span className="flex-1 rounded-r-full" style={{ background: colorOf(day.partner.slug) }} />
          </div>
          <span
            aria-hidden
            className="pointer-events-none absolute top-1/2 h-8 w-8 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-ground-raised bg-ink"
            style={{ left: `${pct}%` }}
          />
          <input
            type="range"
            aria-label={`How much of it is yours: slide to move it between you and ${day.partner.displayName}`}
            min={0}
            max={total}
            step={step * each}
            value={row.mine}
            disabled={total <= 0}
            onChange={(e) => {
              const m = round(Number(e.target.value));
              onRow({ ...row, mine: m, theirs: round(total - m) });
            }}
            className="absolute -inset-x-4 inset-y-0 h-full opacity-0"
            style={{ width: "calc(100% + 2rem)" }}
          />
        </div>
      ) : null}

      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 text-[0.85rem] text-ink-dim">
          {shared ? `${amountLabel(food, unit, total)} in all` : ""}
          {left !== null ? `${shared ? " · " : ""}${amountLabel(food, unit, Math.max(0, left - total))} stays in the fridge` : ""}
        </span>
        {shared ? (
          <>
            <button aria-label="Less in all" onClick={() => nudge(-big)} className="h-11 w-11 shrink-0 rounded-full border border-hairline-strong text-[1.3rem] text-ink">
              −
            </button>
            <button aria-label="More in all" onClick={() => nudge(big)} className="h-11 w-11 shrink-0 rounded-full border border-hairline-strong text-[1.3rem] text-ink">
              +
            </button>
          </>
        ) : null}
      </div>

      {food.countedOnly ? null : (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Counted in">
          {(units.length > 1 ? units : []).map((label, i) => (
            <button
              key={label}
              aria-pressed={unit === i}
              onClick={() => onRow({ ...row, unit: i })}
              className={pill}
              style={{
                borderColor: unit === i ? "var(--ink)" : "var(--hairline-strong)",
                background: unit === i ? "var(--ink)" : "transparent",
                color: unit === i ? "var(--ground)" : "var(--ink)",
                fontWeight: unit === i ? 700 : 400,
              }}
            >
              {label === "g" ? "g" : plural(label, 2)}
            </button>
          ))}
          {piece ? null : (
            <button onClick={() => setPiece({ label: "", grams: "", busy: false, error: null })} className={`${pill} border-hairline text-ink-dim`}>
              {food.servings.length ? "+ Another unit" : "+ Count by the piece"}
            </button>
          )}
        </div>
      )}
      {piece ? (
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <input
              aria-label="What one is called"
              placeholder="egg"
              value={piece.label}
              onChange={(e) => setPiece({ ...piece, label: e.target.value, error: null })}
              className="h-11 min-w-0 flex-1 rounded-[10px] border border-hairline bg-ground-sunk px-3 text-[1rem] text-ink placeholder:text-ink-faint focus:outline-none"
            />
            <input
              aria-label="Grams in one"
              placeholder="50"
              inputMode="decimal"
              value={piece.grams}
              onChange={(e) => setPiece({ ...piece, grams: e.target.value.replace(/[^\d.,]/g, "").replace(",", "."), error: null })}
              className="h-11 w-20 rounded-[10px] border border-hairline bg-ground-sunk px-3 text-[1rem] tabular-nums text-ink placeholder:text-ink-faint focus:outline-none"
            />
            <span className="text-[0.9rem] text-ink-dim">g</span>
          </div>
          <p className="text-[0.85rem] leading-snug text-ink-dim">
            {piece.error ?? "What one is called, and what the part you eat weighs. It's kept for next time."}
          </p>
          <div className="flex gap-2">
            <button onClick={() => setPiece(null)} className={`${pill} flex-1 border-hairline text-ink-dim`}>
              Cancel
            </button>
            <button onClick={savePiece} disabled={piece.busy} className={`${pill} flex-1 border-hairline-strong text-ink`}>
              {piece.busy ? "…" : "Count in these"}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
