"use client";

import Link from "next/link";
import { useState } from "react";
import type { FridgeItem, FridgeKind, FridgeView } from "@/lib/health/fridge";
import { ComposerBar } from "./ComposerBar";
import { LogSheet } from "./LogSheet";
import { Sheet } from "./Sheet";
import { amountLabel, unitFor, usual } from "./card";
import { NumberField, amountText, fmt, plural } from "./fields";

/** Two helpings or fewer left is running low. */
const LOW = 2;
/** How many of the rest show before "N more". */
const SHOWN = 6;

/** "2", "80g", "16 packs", "1.8 kg": what is left, in the unit the food is counted in when it comes out even. */
function leftText(item: FridgeItem): string {
  const unit = unitFor(item.food, item.left, 0);
  if (unit === item.food.servings.length && item.left >= 1000) return `${fmt(item.left / 1000)} kg`;
  return amountLabel(item.food, unit, item.left);
}

/**
 * The fridge (healthspec.md §5.10, §8): what is in the house, with what is
 * running low first. A tap on a food corrects it when it has drifted. The
 * box along the bottom is how shopping goes in: say it, type it, or
 * photograph the receipt, the shopping or a new label, and it becomes a card
 * to check before anything is stocked.
 */
export function Fridge({ fridge, drafts }: { fridge: FridgeItem[]; drafts: number }) {
  const [items, setItems] = useState(fridge);
  const [open, setOpen] = useState<FridgeItem | null>(null);
  const [all, setAll] = useState(false);
  const [buying, setBuying] = useState<{ audio?: Blob; photo?: File } | null>(null);
  const low = items.filter((i) => i.left <= LOW * usual(i.food));
  const rest = items.filter((i) => !low.includes(i));
  const shown = all || rest.length <= SHOWN + 1 ? rest : rest.slice(0, SHOWN);

  const list = (title: string, rows: FridgeItem[], more?: number) => (
    <section aria-label={title}>
      <h2 className="pb-1.5 text-[0.8rem] font-normal text-ink-dim">{title}</h2>
      <ul className="border-b border-hairline">
        {rows.map((item) => (
          <li key={item.food.id} className="border-t border-hairline">
            <button onClick={() => setOpen(item)} className="flex min-h-[3.25rem] w-full items-center gap-3 text-left">
              <span className="min-w-0 flex-1 truncate text-[1.05rem]">{item.food.name}</span>
              <span className="shrink-0 text-[1.05rem] font-bold tabular-nums">{leftText(item)}</span>
            </button>
          </li>
        ))}
        {more ? (
          <li className="border-t border-hairline">
            <button onClick={() => setAll(true)} className="flex min-h-[3.25rem] w-full items-center text-left text-[1.05rem] text-ink-dim">
              {more} more
            </button>
          </li>
        ) : null}
      </ul>
    </section>
  );

  return (
    // Tall enough to fill the screen under the header and the numbers, so the box sits at the bottom edge.
    <div className="flex flex-col gap-5 px-5 pt-3" style={{ minHeight: "calc(100dvh - 7.5rem - var(--safe-top) - var(--bottom-chrome))" }}>
      <header className="flex items-baseline gap-3">
        <h1 className="flex-1 text-[1.75rem] leading-none font-bold">Fridge</h1>
        <span className="text-[0.9rem] text-ink-dim">
          {items.length} {items.length === 1 ? "food" : "foods"}
        </span>
      </header>

      {items.length ? (
        <>
          {low.length ? list("Running low", low) : null}
          {rest.length ? list(low.length ? "Everything else" : "In the house", shown, rest.length - shown.length) : null}
        </>
      ) : (
        <p className="text-[1rem] leading-relaxed text-ink-dim">Nothing in the fridge yet. Tell the box below what you bought.</p>
      )}

      <nav className="flex flex-wrap gap-x-5 text-[0.95rem] text-ink-dim">
        <Link href="/cook" className="flex h-11 items-center underline decoration-hairline-strong underline-offset-4">
          Cook
        </Link>
        <Link href="/foods" className="flex h-11 items-center underline decoration-hairline-strong underline-offset-4">
          Every food
        </Link>
        {drafts ? (
          <Link href="/review" className="flex h-11 items-center text-ink underline decoration-hairline-strong underline-offset-4">
            {drafts} to check
          </Link>
        ) : null}
      </nav>

      {/* Within reach of a thumb, above whatever chrome is at the bottom. */}
      <div className="sticky -mx-5 mt-auto border-t border-hairline bg-ground/95 px-4 pt-3 pb-3 backdrop-blur-sm" style={{ bottom: "var(--bottom-chrome)" }}>
        <ComposerBar
          placeholder="What did you buy?"
          onOpen={() => setBuying({})}
          onAudio={(audio) => setBuying({ audio })}
          onPhoto={(photo) => setBuying({ photo })}
          photoLabel="Photograph the shopping"
        />
      </div>

      {buying ? (
        <LogSheet shop start={buying.audio || buying.photo ? buying : undefined} onClose={() => setBuying(null)} onStocked={setItems} />
      ) : null}
      {open ? (
        <FridgeItemSheet
          item={open}
          onClose={() => setOpen(null)}
          onChanged={(next) => {
            setItems(next);
            setOpen(null);
          }}
        />
      ) : null}
    </div>
  );
}

/** Keeping the fridge honest (§5.10): it drifts, and these are the three ways to say what's really there. */
function FridgeItemSheet({
  item,
  onClose,
  onChanged,
}: {
  item: FridgeItem;
  onClose: () => void;
  onChanged: (items: FridgeItem[]) => void;
}) {
  // A food counted by the pack is corrected in packs; its grams are only nominal.
  const unit = item.food.countedOnly ? (item.food.servings[0] ?? null) : null;
  const each = unit?.grams ?? 1;
  const was = unit ? Math.round((item.left / each) * 10) / 10 : Math.round(item.left);
  const [amount, setAmount] = useState<number | null>(was);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(kind: FridgeKind, amount?: number) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/fridge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ foodId: item.food.id, kind, grams: amount }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "That didn't work");
      onChanged((json as FridgeView).items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't work");
      setBusy(false);
    }
  }

  const quiet = "flex-1 rounded-[10px] border border-hairline py-3 text-[0.95rem] text-ink-dim";
  return (
    <Sheet onClose={onClose}>
      <p className="text-[1.1rem]">{item.food.name}</p>
      <p className="text-[0.85rem] text-ink-dim">
        {amountText(item.food, item.left, item.count)} in the fridge
      </p>
      <div className="flex items-end gap-2 pt-4">
        <div className="w-32">
          <NumberField label={`Really there, in ${unit ? plural(unit.label, 2) : "grams"}`} value={amount} onChange={setAmount} />
        </div>
        <button
          disabled={busy || amount === null || amount === was}
          onClick={() => amount !== null && send("set", amount * each)}
          className="flex-1 rounded-[10px] border border-hairline-strong bg-ground-raised py-2.5 text-[0.95rem] text-ink disabled:text-ink-faint"
        >
          Set amount
        </button>
      </div>
      <div className="flex gap-2 pt-3">
        <button disabled={busy} onClick={() => send("finished")} className={quiet}>
          Finished
        </button>
        <button disabled={busy} onClick={() => send("discarded")} className={quiet}>
          Threw it out
        </button>
      </div>
      <Link href={`/library/${item.food.id}`} className="block pt-4 text-center text-[0.9rem] text-ink-dim">
        Fix this food&rsquo;s numbers
      </Link>
      {error ? <p className="pt-3 text-center text-[0.9rem] text-ink-dim">{error}</p> : null}
    </Sheet>
  );
}
