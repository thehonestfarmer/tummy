"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { HealthDayView, RecentFood } from "@/lib/health/entries";
import { WORD, fit, mealsAt, of, roomFor } from "@/lib/health/fit";
import type { FoodView, LibraryView } from "@/lib/health/foods";
import type { FridgeItem, FridgeView } from "@/lib/health/fridge";
import type { Guess } from "@/lib/health/guesses";
import type { MealRead, ReadUnknown } from "@/lib/health/quicklog";
import { uploadFoodImage } from "@/lib/health/upload";
import { formatDay } from "@/lib/health/zone";
import { prepare } from "@/lib/resize";
import { ComposerBar } from "./ComposerBar";
import { useHealthDay } from "./HealthDay";
import { colorOf } from "./MacroBar";
import { MealCard } from "./MealCard";
import { ScanStep } from "./ScanStep";
import { Sheet } from "./Sheet";
import { TableRows, useTableRows } from "./TableRows";
import { amountLabel, eachOf, round, rowOf, saidAmount, unitFor, usual, type CardRow } from "./card";

const fold = (s: string | null | undefined) => (s ?? "").normalize("NFKC").toLowerCase();

async function send<T>(url: string, body: BodyInit, json = true): Promise<T> {
  const res = await fetch(url, { method: "POST", headers: json ? { "Content-Type": "application/json" } : undefined, body });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((out as { error?: string }).error ?? "That didn't work");
  return out as T;
}

type View =
  | { kind: "main" }
  /** A label photographed, or a food being looked up by name: read, shown, and confirmed in place. */
  | { kind: "scan"; draftId: number | null; named?: string; then?: ReadUnknown }
  /** "How much chicken should we cook?", answered. */
  | { kind: "answer"; said: string; food: FoodView; solo: boolean };

/**
 * Logging food (healthspec.md §5.6). The sheet opens on a few guesses for
 * this hour and a box along the bottom. A word finds a food; a sentence,
 * spoken or typed, is read into rows; a photo of a label becomes a food.
 * Every route ends on the meal card, and one button logs what is on it.
 *
 * With `shop` it is the shopping card instead (§5.10): the same box and the
 * same rows, but each row is how much was bought, a photo may be the receipt
 * or the shopping itself, and the button puts it all in the fridge.
 */
export function LogSheet({
  start,
  shop = false,
  onClose,
  onStocked,
}: {
  start?: { audio?: Blob; photo?: File };
  shop?: boolean;
  onClose: () => void;
  /** The fridge as it stands once a shopping card has gone in. */
  onStocked?: (items: FridgeItem[]) => void;
}) {
  const { day, setDay, toast, date } = useHealthDay();
  const [library, setLibrary] = useState<FoodView[] | null>(null);
  const [recents, setRecents] = useState<RecentFood[]>([]);
  const [guesses, setGuesses] = useState<Guess[] | null>(null);
  const [fridge, setFridge] = useState<FridgeItem[]>([]);
  const [query, setQuery] = useState("");
  const [view, setView] = useState<View>({ kind: "main" });
  const [rows, setRows] = useState<CardRow[]>([]);
  const [unknown, setUnknown] = useState<ReadUnknown[]>([]);
  const [said, setSaid] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  // What is being waited on, and the sentence it is about when there is one.
  const [reading, setReading] = useState<{ said: string; doing: string } | null>(null);
  const [logging, setLogging] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetch("/api/foods", { cache: "no-store" })
      .then((r) => r.json())
      .then((json: LibraryView) => live && setLibrary(json.foods))
      .catch(() => live && setError("Couldn't load your foods."));
    if (shop) return;
    fetch("/api/recents", { cache: "no-store" })
      .then((r) => r.json())
      .then((json: { guesses?: Guess[]; recents?: RecentFood[] }) => {
        if (!live) return;
        setGuesses(json.guesses ?? []);
        setRecents(json.recents ?? []);
      })
      .catch(() => live && setGuesses([]));
    fetch("/api/fridge", { cache: "no-store" })
      .then((r) => r.json())
      .then((json: FridgeView) => live && setFridge(json.items ?? []))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [shop]);

  const left = useCallback((foodId: number) => (shop ? null : (fridge.find((i) => i.food.id === foodId)?.left ?? null)), [fridge, shop]);

  /** A food by id: from the list in hand, or fetched when it was made a moment ago. */
  const foodBy = useCallback(
    async (id: number): Promise<FoodView | null> => {
      const have = library?.find((f) => f.id === id);
      if (have) return have;
      const res = await fetch(`/api/foods/${id}`, { cache: "no-store" });
      if (!res.ok) return null;
      const food = (await res.json()) as FoodView;
      setLibrary((l) => (l ? [food, ...l.filter((f) => f.id !== food.id)] : [food]));
      return food;
    },
    [library],
  );

  /** Rows onto the card. The same food again replaces its row, where it was, rather than doubling it. */
  const put = (next: CardRow[], opening?: number) => {
    setRows((have) => [...have.map((r) => next.find((n) => n.food.id === r.food.id) ?? r), ...next.filter((n) => !have.some((r) => r.food.id === n.food.id))]);
    setQuery("");
    setError(null);
    setOpen(opening ?? null);
    setView({ kind: "main" });
  };

  /** A food picked by hand starts from what was had last time, or its usual amount. */
  const pick = (food: FoodView) => {
    const last = recents.find((r) => r.foodId === food.id);
    if (shop) put([rowOf(food, usual(food), 0, true)], food.id);
    else put([rowOf(food, last?.grams ?? usual(food), last?.partnerGrams ?? 0, !last)], food.id);
  };

  /** "Make mine 200", "only 4 yogurts": a new amount for a row already on the card. */
  const change = (c: Extract<MealRead, { kind: "change" }>) => {
    // The food that was named, else the row that is open, else the only row there is.
    const row = rows.find((r) => r.food.id === c.foodId) ?? rows.find((r) => r.food.id === open) ?? (rows.length === 1 ? rows[0] : undefined);
    if (!rows.length) throw new Error("There is nothing on the card to change yet.");
    if (!row) throw new Error("Which food? Say its name with the amount, or tap its row.");
    if (c.quantity === null) throw new Error("Didn't catch the new amount.");
    // A bare number is in whatever the row is counted in: "2" of a row in packs is two packs.
    // One too big to be a count ("make mine 200") was a weight.
    const counted = row.unit < row.food.servings.length && (c.quantity < 20 || row.food.countedOnly);
    const said = c.unit === null ? { grams: counted ? c.quantity * eachOf(row.food, row.unit) : c.quantity, assumed: false } : saidAmount(row.food, c.quantity, c.unit);
    if (said.assumed) throw new Error(`Couldn't tell how much that is. Tap ${row.food.name} to set it.`);
    const grams = round(said.grams);
    const total = row.mine + row.theirs;
    const next =
      shop || c.who === "me"
        ? { ...row, mine: grams }
        : c.who === "partner"
          ? { ...row, theirs: grams }
          : c.who === "both"
            ? { ...row, mine: round(grams / 2), theirs: round(grams / 2) }
            : row.theirs > 0 && total > 0
              ? { ...row, mine: round((grams * row.mine) / total), theirs: round((grams * row.theirs) / total) }
              : { ...row, mine: grams };
    setRows((have) => have.map((r) => (r.food.id === row.food.id ? { ...next, assumed: false } : r)));
    setQuery("");
    setOpen(null);
  };

  const take = async (read: MealRead) => {
    if (read.kind === "done") {
      setDay(read.day);
      onClose();
      toast({ text: read.message });
      return;
    }
    if (read.kind === "how_much") {
      const food = read.foodId === null ? null : await foodBy(read.foodId);
      if (!food) throw new Error(`Couldn't find “${read.phrase}” in your foods.`);
      setQuery("");
      setView({ kind: "answer", said: read.text, food, solo: read.who === "me" });
      return;
    }
    if (read.kind === "change") return change(read);
    const made: CardRow[] = [];
    for (const r of read.rows) {
      const food = await foodBy(r.foodId);
      if (!food) continue;
      // Said for one of you about a food already on the card: the other's amount stands.
      const have = r.only ? rows.find((x) => x.food.id === r.foodId) : undefined;
      if (have) made.push({ ...have, mine: r.only === "mine" ? round(r.grams) : have.mine, theirs: r.only === "theirs" ? round(r.partnerGrams) : have.theirs, assumed: false });
      else made.push(rowOf(food, r.grams, r.partnerGrams, r.assumed));
    }
    if (!made.length && !read.unknown.length) throw new Error("Didn't catch a food in that.");
    setSaid(read.text);
    setUnknown((u) => [...u, ...read.unknown]);
    put(made);
  };

  /** A sentence, typed or spoken, read into rows. */
  const read = async (what: string | Blob) => {
    setError(null);
    setReading(typeof what === "string" ? { said: what, doing: "Reading it…" } : { said: "", doing: "Listening back…" });
    const card = rows.map((r) => r.food.id);
    try {
      if (typeof what === "string") await take(await send<MealRead>("/api/quick", JSON.stringify({ text: what, card, shop })));
      else {
        const form = new FormData();
        form.append("audio", what, "clip");
        form.append("card", JSON.stringify(card));
        if (shop) form.append("shop", "1");
        await take(await send<MealRead>("/api/voice", form, false));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't work");
    } finally {
      setReading(null);
    }
  };

  /** The photo goes up and becomes a draft, read in the background; ScanStep waits for it. */
  const photograph = async (photo: File) => {
    setError(null);
    if (shop) return photographShopping(photo);
    setView({ kind: "scan", draftId: null });
    try {
      const url = await uploadFoodImage(await prepare(photo));
      const { id } = await send<{ id: number }>("/api/foods", JSON.stringify({ images: [url] }));
      setView({ kind: "scan", draftId: id });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't send that photo");
      setView({ kind: "main" });
    }
  };

  /**
   * At the fridge a photo may be the receipt or the shopping itself, which
   * reads into rows, or one new food's label, which becomes a food. It is
   * sent both ways at once, so neither waits on the other.
   */
  const photographShopping = async (photo: File) => {
    setReading({ said: "", doing: "Reading the photo…" });
    const discard = (id: number | null) => {
      if (id !== null) void send("/api/review", JSON.stringify({ action: "discard", id })).catch(() => {});
    };
    try {
      const url = await uploadFoodImage(await prepare(photo));
      const draft = send<{ id: number }>("/api/foods", JSON.stringify({ images: [url] }))
        .then((d) => d.id)
        .catch(() => null);
      let seen: MealRead | { kind: "label" | "other" };
      try {
        seen = await send("/api/shop/photo", JSON.stringify({ image: url, card: rows.map((r) => r.food.id) }));
      } catch (err) {
        discard(await draft);
        throw err;
      }
      const id = await draft;
      if (seen.kind === "meal") {
        discard(id);
        await take(seen);
      } else if (seen.kind === "label" && id !== null) setView({ kind: "scan", draftId: id });
      else {
        discard(id);
        throw new Error("Couldn't see any food in that photo.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't read that photo");
    } finally {
      setReading(null);
    }
  };

  // Opened from Home by the mic or the camera: carry on with what was recorded or taken.
  const begin = useRef(() => {});
  useEffect(() => {
    begin.current = () => {
      if (start?.audio) void read(start.audio);
      else if (start?.photo) void photograph(start.photo);
    };
  });
  useEffect(() => {
    // A moment later, so a development double-mount starts it once.
    const timer = setTimeout(() => begin.current(), 0);
    return () => clearTimeout(timer);
  }, []);

  /** A food for something said that wasn't settled, at the amount that was said. */
  const settle = async (item: ReadUnknown, food: FoodView) => {
    const { grams, assumed } = saidAmount(food, item.quantity, item.unit);
    const mine = shop ? grams : item.who === "partner" ? 0 : item.who === "both" ? grams / 2 : grams;
    const theirs = shop ? 0 : item.who === "partner" ? grams : item.who === "both" ? grams / 2 : 0;
    setUnknown((u) => u.filter((x) => x !== item));
    put([rowOf(food, mine, theirs, assumed)]);
  };
  const choose = async (item: ReadUnknown, choice: { foodId: number } | { tableId: number }) => {
    setError(null);
    try {
      const food =
        "foodId" in choice ? await foodBy(choice.foodId) : (await send<{ food: FoodView }>("/api/reference", JSON.stringify({ id: choice.tableId }))).food;
      if (!food) throw new Error("Couldn't load that food.");
      setLibrary((l) => (l ? [food, ...l.filter((f) => f.id !== food.id)] : [food]));
      await settle(item, food);
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't work");
    }
  };
  const lookUp = async (item: ReadUnknown) => {
    setError(null);
    try {
      const { id } = await send<{ id: number }>("/api/foods", JSON.stringify({ name: item.phrase }));
      setView({ kind: "scan", draftId: id, named: item.phrase, then: item });
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't work");
    }
  };

  async function log() {
    setError(null);
    setLogging(true);
    try {
      if (shop) {
        const bought = rows.filter((r) => r.mine > 0);
        const fridge = await send<FridgeView>("/api/fridge", JSON.stringify({ items: bought.map((r) => ({ foodId: r.food.id, grams: r.mine })) }));
        onStocked?.(fridge.items);
        onClose();
        toast({ text: `${bought.length === 1 ? `${bought[0].food.name} is` : `${bought.length} foods are`} in the fridge.` });
        return;
      }
      const out = await send<{ ids: number[]; kcal: number; day: HealthDayView }>(
        "/api/entries",
        JSON.stringify({
          items: rows.filter((r) => r.mine > 0 || r.theirs > 0).map((r) => ({ foodId: r.food.id, grams: r.mine, partnerGrams: r.theirs })),
          // `date` is set only on a past day: something forgotten goes where it belongs.
          date: date ?? undefined,
          said: said ?? undefined,
        }),
      );
      setDay(out.day);
      onClose();
      const shared = rows.some((r) => r.theirs > 0);
      toast({
        text: `Added ${rows.length === 1 ? rows[0].food.name : `${rows.length} foods`}${shared ? " for both of you" : ""} · ${out.kcal} kcal`,
        undo: async () => setDay(await send<HealthDayView>("/api/quick/undo", JSON.stringify({ ids: out.ids }))),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't log that");
      setLogging(false);
    }
  }

  const results = useMemo(() => {
    const q = fold(query.trim());
    if (!library || !q) return [];
    return library.filter((f) => [f.name, f.nameJa, f.brand, ...f.aliases].some((s) => fold(s).includes(q))).slice(0, 12);
  }, [library, query]);
  const table = useTableRows(query, results);

  const typing = query.trim().length > 0;
  const carded = rows.length > 0 || unknown.length > 0;
  const loggable = rows.some((r) => r.mine > 0 || r.theirs > 0) && !unknown.length;
  const shared = rows.some((r) => r.theirs > 0);
  const going = rows.filter((r) => r.mine > 0).length;

  return (
    <Sheet onClose={onClose} tall>
      <div className="min-h-0 flex-1 overflow-y-auto pt-1 pb-3">
        {view.kind === "scan" ? (
          <ScanStep
            key={view.draftId ?? "sending"}
            draftId={view.draftId}
            named={view.named}
            onRetake={() => {
              // The draft it made would otherwise sit in Review for nobody.
              if (view.draftId !== null) void send("/api/review", JSON.stringify({ action: "discard", id: view.draftId })).catch(() => {});
              setView({ kind: "main" });
            }}
            onClose={onClose}
            onFood={(food) => {
              setLibrary((l) => (l ? [food, ...l.filter((f) => f.id !== food.id)] : [food]));
              if (view.then) void settle(view.then, food);
              else pick(food);
            }}
          />
        ) : reading !== null ? (
          <div className="py-2">
            {reading.said ? <p className="text-[0.95rem] leading-snug text-ink-dim">&ldquo;{reading.said}&rdquo;</p> : null}
            <p className="pt-2 text-[1.05rem]">{reading.doing}</p>
          </div>
        ) : view.kind === "answer" ? (
          <HowMuch
            said={view.said}
            food={view.food}
            solo={view.solo}
            left={left(view.food.id)}
            onUse={(mine, theirs) => put([rowOf(view.food, mine, theirs)])}
            onBack={() => setView({ kind: "main" })}
          />
        ) : typing ? (
          <ul className="flex min-h-full flex-col justify-end">
            {results.map((f) => (
              <li key={f.id} className="border-b border-hairline">
                <button onClick={() => pick(f)} className="flex min-h-[3.25rem] w-full items-baseline gap-2 py-2.5 text-left">
                  <span className="min-w-0 flex-1 truncate text-[1.05rem]">{f.name}</span>
                  {f.nameJa ? <span className="max-w-[35%] truncate text-[0.8rem] text-ink-faint">{f.nameJa}</span> : null}
                </button>
              </li>
            ))}
            <TableRows
              table={table}
              onError={setError}
              onFood={(food) => {
                setLibrary((l) => (l ? [food, ...l.filter((f) => f.id !== food.id)] : [food]));
                pick(food);
              }}
            />
            <li className="pt-3 text-[0.85rem] text-ink-dim">Pick one, or send it to have the whole sentence read.</li>
          </ul>
        ) : carded ? (
          <MealCard
            said={said}
            rows={rows}
            onRows={setRows}
            unknown={unknown}
            onPick={choose}
            onLookUp={lookUp}
            onSkip={(item) => setUnknown((u) => u.filter((x) => x !== item))}
            left={left}
            open={open}
            onOpen={setOpen}
            shop={shop}
          />
        ) : (
          <div className="flex min-h-full flex-col justify-end gap-2.5">
            {shop ? (
              <p className="text-[0.95rem] leading-relaxed text-ink-dim">
                Say or type what you bought: &ldquo;two packs of chicken thigh, six yogurts and five bananas&rdquo;. Or photograph the receipt, the shopping, or
                the label of something new.
              </p>
            ) : guesses === null || library === null ? (
              <p className="text-[0.95rem] text-ink-dim">…</p>
            ) : guesses.length ? (
              <>
                <p className="text-[0.8rem] text-ink-dim">Likely now</p>
                {guesses.map((g, i) => {
                  const made = g.rows
                    .map((r) => ({ r, food: library.find((f) => f.id === r.foodId) }))
                    .filter((x): x is { r: Guess["rows"][number]; food: FoodView } => !!x.food)
                    .map(({ r, food }) => rowOf(food, r.grams, r.partnerGrams));
                  if (!made.length) return null;
                  const [one] = made;
                  const kcal = made.reduce((n, r) => n + of(r.food.per100, r.mine).kcal, 0);
                  const inFridge = g.title ? null : left(one.food.id);
                  return (
                    <button
                      key={i}
                      onClick={() => put(made)}
                      className="flex min-h-[4.25rem] items-center gap-3 rounded-2xl border border-hairline bg-ground-raised px-3.5 py-3 text-left"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[1.05rem] font-semibold">{g.title ?? one.food.name}</span>
                        <span className="block truncate text-[0.85rem] text-ink-dim">
                          {g.title
                            ? made.map((r) => r.food.name).join(", ")
                            : `${amountLabel(one.food, one.unit, one.mine)}${one.theirs > 0 ? ` you, ${amountLabel(one.food, one.unit, one.theirs)} ${day.partner.displayName}` : ""}${
                                inFridge !== null ? ` · ${amountLabel(one.food, unitFor(one.food, inFridge, 0), inFridge)} in the fridge` : ""
                              }`}
                        </span>
                      </span>
                      <span className="shrink-0 text-[0.9rem] tabular-nums text-ink-dim">{Math.round(kcal)} kcal</span>
                    </button>
                  );
                })}
              </>
            ) : (
              <p className="text-[0.95rem] leading-relaxed text-ink-dim">
                Type a word to find a food, or a whole sentence: &ldquo;two eggs and rice, shared the chicken with {day.partner.displayName}&rdquo;.
              </p>
            )}
          </div>
        )}
      </div>

      {error ? <p className="pb-2 text-center text-[0.9rem] text-ink-dim">{error}</p> : null}
      {view.kind === "main" && reading === null ? (
        <div className="flex shrink-0 flex-col gap-2.5">
          <ComposerBar
            placeholder={carded ? "Add or change something" : shop ? "What did you buy?" : date === null ? "What did you eat?" : `What did you eat on ${formatDay(day.date)}?`}
            value={query}
            onChange={setQuery}
            onSubmit={() => void read(query.trim())}
            onAudio={(audio) => void read(audio)}
            onPhoto={(photo) => void photograph(photo)}
            autoFocus={!start}
            voice={shop || date === null}
            photoLabel={shop ? "Photograph the shopping" : undefined}
          />
          {carded && !typing && unknown.length ? (
            <p className="text-center text-[0.85rem] text-ink-dim">Settle the {unknown.length === 1 ? "one" : "ones"} still asked about first, or leave {unknown.length === 1 ? "it" : "them"} out.</p>
          ) : null}
          {carded && !typing ? (
            <button onClick={log} disabled={!loggable || logging} className="h-14 rounded-2xl bg-ink text-[1.15rem] font-bold text-ground disabled:opacity-50">
              {logging ? "…" : shop ? `Put ${going} in the fridge` : shared ? "Log for both of you" : "Log"}
            </button>
          ) : null}
        </div>
      ) : null}
    </Sheet>
  );
}

/**
 * "How much chicken should we cook tonight?" (§5.13). The most of the food
 * that fits what each of you has left for this meal, capped at what the
 * fridge holds, with one sentence saying what stopped it there.
 */
function HowMuch({
  said,
  food,
  solo,
  left,
  onUse,
  onBack,
}: {
  said: string;
  food: FoodView;
  solo: boolean;
  left: number | null;
  onUse: (mine: number, theirs: number) => void;
  onBack: () => void;
}) {
  const { day } = useHealthDay();
  const meals = mealsAt(new Date().getHours());
  const mineRoom = roomFor(day.me, meals);
  const theirRoom = solo ? null : roomFor(day.partner, meals);
  const unit = food.servings.length && food.countedOnly ? 0 : food.servings.length;
  const each = eachOf(food, unit);
  const by = unit === food.servings.length ? 10 : 0.5 * each;

  if (!mineRoom) {
    return (
      <div className="py-2">
        <p className="text-[0.95rem] text-ink-dim">&ldquo;{said}&rdquo;</p>
        <p className="pt-3 text-[1.05rem] leading-snug">That needs a daily target to work from. Set one in Settings first.</p>
        <button onClick={onBack} className="mt-4 h-12 w-full rounded-2xl border border-hairline-strong text-[1rem] text-ink">
          Back
        </button>
      </div>
    );
  }

  const a = fit(food.per100, mineRoom);
  const b = theirRoom ? fit(food.per100, theirRoom) : null;
  let gm = a.grams;
  let gt = b?.grams ?? 0;
  const capped = left !== null && gm + gt > left;
  if (capped) {
    const k = left / (gm + gt);
    gm *= k;
    gt *= k;
  }
  const down = (g: number) => round(Math.floor(g / by + 1e-9) * by);
  const mine = down(gm);
  const theirs = down(gt);
  const total = round(mine + theirs);
  const when = meals > 1 ? "this meal" : "the rest of today";
  const after = (room: typeof mineRoom, grams: number) => Math.max(0, Math.round(room.kcal - of(food.per100, grams).kcal));
  const why = capped
    ? "That is all the fridge has."
    : b && a.by !== b.by
      ? `${cap(WORD[a.by])} runs out first for you, ${WORD[b.by]} for ${day.partner.displayName}.`
      : `${cap(WORD[a.by])} runs out first${b ? " for both of you" : ""}.`;

  return (
    <div className="flex flex-col gap-4 py-2">
      <p className="text-[0.95rem] leading-snug text-ink-dim">&ldquo;{said}&rdquo;</p>
      <div className="flex flex-col gap-4 rounded-2xl border border-hairline-strong bg-ground-raised px-4 py-[1.1rem]">
        {total > 0 ? (
          <>
            <div className="flex items-baseline gap-2.5">
              <span className="text-[2.5rem] leading-none font-bold tabular-nums">{amountLabel(food, unit, total)}</span>
              <span className="min-w-0 text-[0.95rem] text-ink-dim">
                of {food.name}
                {left !== null ? ` · ${amountLabel(food, unit, left)} in the fridge` : ""}
              </span>
            </div>
            {b ? (
              <ul>
                {(
                  [
                    ["You", day.me.slug, mine],
                    [day.partner.displayName, day.partner.slug, theirs],
                  ] as const
                ).map(([name, slug, grams]) => (
                  <li key={name} className="flex items-center gap-2.5 border-t border-hairline py-2.5">
                    <span aria-hidden className="h-2 w-2 rounded-full" style={{ background: colorOf(slug) }} />
                    <span className="flex-1 text-[1rem]">{name}</span>
                    <span className="text-[1.1rem] font-bold tabular-nums">{amountLabel(food, unit, grams)}</span>
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="text-[0.95rem] leading-relaxed text-ink-dim">
              The most that fits {when}. {why} It leaves you {after(mineRoom, mine).toLocaleString("en-US")} kcal
              {theirRoom ? ` and ${day.partner.displayName} ${after(theirRoom, theirs).toLocaleString("en-US")}` : ""} for everything else {meals > 1 ? "in the meal" : "today"}.
            </p>
            <button onClick={() => onUse(mine, theirs)} className="h-[3.25rem] rounded-2xl bg-ink text-[1.05rem] font-bold text-ground">
              Use these amounts
            </button>
          </>
        ) : (
          <p className="text-[1.05rem] leading-snug">
            There is no room left for {food.name} {when}.
          </p>
        )}
      </div>
      <button onClick={onBack} className="h-11 text-[0.95rem] text-ink-dim">
        Back
      </button>
    </div>
  );
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
