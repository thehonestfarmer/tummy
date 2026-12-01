import "server-only";
import { after } from "next/server";
import { createMcpHandler } from "mcp-handler";
import { z } from "zod";
import { sql } from "../db";
import type { User } from "../auth";
import { ANCHOR_TZ } from "../config";
import { submitFromChat, confirmFromChat, draftsForChat, type ChatFood } from "./chat";
import { askChoice, closeChoice, openChoice } from "./choices";
import type { Client } from "./client";
import {
  addPendingLog,
  deleteEntry,
  getHealthDay,
  logEntry,
  logShared,
  recentFoods,
  updateEntry,
  partnerOf,
  targetFor,
  type HealthDayView,
} from "./entries";
import { changeFridge, getFridge } from "./fridge";
import { createNamedDraft, FoodPatchSchema, getFood, getLibrary, readDraft, searchFoods, updateFood } from "./foods";
import { getGuidelines, SectionSchema, updateGuideline } from "./guidance";
import { once } from "./once";
import { EQUIPMENT, EXERCISE_KINDS, getRoutines, listExercises, PlanInput, pushPlan, removeRoutine, setInRotation, updateExercise, type PlanView } from "./plans";
import { CorrectionSchema, PrintedSchema, type Printed } from "./printed";
import { learnAlias, quickLog, resolvePending, undoLast, type PendingItem } from "./quicklog";
import { lastZoneOf } from "./tokens";
import { deleteRun, logRun, recentRuns } from "./runs";
import {
  BACKDATE_DAYS,
  checkSet,
  deleteSet,
  exerciseHistory,
  finishWorkout,
  getSession,
  getWorkout,
  logSet,
  moveSets,
  pastSession,
  startWorkout,
  updateSet,
  type PastSession,
  type SetView,
  type WorkoutView,
} from "./workout";
import { dateIn, isDate } from "./zone";

/**
 * Tummy over MCP, for Claude and ChatGPT (mcpspec.md). The app owns every
 * fact and every number; the assistant is a client with no memory of its own.
 * The rules are enforced by what the tools accept, not by asking:
 *
 *   1. No tool that logs accepts macros. `log_food` takes words, or a food
 *      id and grams, and the server does the arithmetic.
 *   2. A label comes in as printed and the server converts it. It is saved
 *      as confirmed only when the person has seen exactly the values being
 *      saved; anything the server changed or warned about goes back to be
 *      shown first (see chat.ts).
 *   3. No match is said plainly, with candidates, never filled with a guess.
 *   4. Every write echoes what was stored, and the caller's day.
 *   5. Reads return finished totals, and every food says where its numbers
 *      came from.
 *
 * Each person's connector URL carries their own secret, so the server knows
 * who is calling and no tool takes a user argument. ChatGPT's link adds
 * /chatgpt, so every write records which assistant made it.
 *
 * The claude.ai app shows the model tool descriptions and results but not
 * server instructions, so the rules that matter are in the descriptions.
 */

const INSTRUCTIONS = `Tummy is a private food log for two people, Bunny and Bear. It holds the \
only trustworthy nutrition numbers: a library of foods confirmed from labels and a Japanese food table. \
Call get_context first for anything about today. Call get_guidelines before giving any nutrition or \
training advice, and follow it. Never state calories or macros from memory or from earlier in the \
conversation: look them up every time. Log with log_food in the person's own words. When a tool returns \
needs_choice, ask the person and answer with resolve_choice; never guess an amount or a food. Weigh raw \
unless the person says cooked. Lifting never changes the day's calorie target; a run does, by the \
calories it burned, once it is logged with log_run. When the person shares a Strava screenshot of a run, read \
the date, distance, moving time and calories off it, say what you read, and call log_run. Never state a daily \
weight for someone whose weight is trend-only.`;

const ok = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value, null, 1) }] });
const fail = (message: string) => ({ isError: true, content: [{ type: "text" as const, text: message }] });

async function run(fn: () => Promise<unknown>) {
  try {
    return ok(await fn());
  } catch (err) {
    // Domain errors are worded for people; hand them back for the model to relay.
    return fail(err instanceof Error ? err.message : "That didn't work.");
  }
}

/** The day as an assistant should read it: finished numbers, and what's left. */
async function dayOut(day: HealthDayView, who: "me" | "partner") {
  const side = who === "me" ? day.me : day.partner;
  const remaining = side.target
    ? {
        kcal: side.target.kcal - side.totals.kcal,
        protein_g: Math.round((side.target.protein_g - side.totals.protein_g) * 10) / 10,
        fat_g: Math.round((side.target.fat_g - side.totals.fat_g) * 10) / 10,
        carbs_g: Math.round((side.target.carbs_g - side.totals.carbs_g) * 10) / 10,
      }
    : null;
  return {
    date: day.date,
    person: side.displayName,
    totals: side.totals,
    target: side.target,
    remaining,
    ...(who === "me"
      ? {
          entries: await withSources(
            day.me.entries.map((e) => ({
              entry_id: e.id,
              food_id: e.foodId,
              time: e.clock,
              food: e.name,
              grams: e.grams,
              ...e.macros,
              ...(e.addedBy ? { added_by: e.addedBy } : {}),
              ...(e.sharedMealId ? { shared: true } : {}),
            })),
          ),
        }
      : {}),
  };
}

const SOURCE_WORDS: Record<string, string> = {
  label_ocr: "read from its label, confirmed by a person",
  pack_read: "meat or fish pack, values from the food table or an estimate",
  reference_table: "Japanese food composition table (MEXT)",
  llm_estimate: "a model's estimate, confirmed by a person",
  manual: "typed in by a person",
  recipe: "a dish cooked at home, worked out from its ingredients",
};

/** Principle 8: every food says where its numbers came from. */
async function withSources<T extends { food_id: number | null }>(rows: T[]) {
  const ids = [...new Set(rows.map((r) => r.food_id).filter((id): id is number => id !== null))];
  const sources = ids.length
    ? await sql<{ id: number; source: string | null }[]>`select id, source from foods where id = any(${ids})`
    : [];
  const by = new Map(sources.map((s) => [s.id, s.source]));
  return rows.map((r) => ({ ...r, numbers_from: SOURCE_WORDS[by.get(r.food_id ?? -1) ?? ""] ?? "unknown" }));
}

/** The fridge as an assistant should read it: what is in the house, and how much of each is left. */
async function fridgeOut() {
  const { items } = await getFridge();
  return items.map((i) => ({
    food_id: i.food.id,
    name: i.food.name,
    grams_left: i.left,
    ...(i.count ? { count_left: `${i.count.n} ${i.count.label}` } : {}),
    per_100g: i.food.per100,
  }));
}

/** A plan as an assistant should read it, in the same words push_routine takes. */
function planOut(p: PlanView) {
  return {
    name: p.name,
    ...(p.date ? { date: p.date } : {}),
    ...(p.standsInFor ? { stands_in_for: p.standsInFor } : {}),
    ...(p.inRotation ? {} : { in_rotation: false }),
    ...(p.notes ? { notes: p.notes } : {}),
    blocks: p.blocks.map((b) => ({
      ...(b.label ? { label: b.label } : {}),
      kind: b.kind,
      exercises: b.exercises.map((e) => ({
        exercise: e.exercise.name,
        exercise_id: e.exercise.id,
        equipment: e.exercise.equipment,
        prescription: e.prescription,
        ...(e.targetSets !== null ? { target_sets: e.targetSets } : {}),
        ...(e.repMin !== null ? { rep_min: e.repMin } : {}),
        ...(e.repMax !== null ? { rep_max: e.repMax } : {}),
        ...(e.targetRir !== null ? { target_rir: e.targetRir } : {}),
        ...(e.startLoadKg !== null ? { start_load_kg: e.startLoadKg } : {}),
        step_kg: e.stepKg,
      })),
    })),
  };
}

const setOut = (s: SetView) => ({
  set_id: s.id,
  ...(s.warmup ? { warmup: true } : {}),
  ...(s.loadKg !== null ? { load_kg: s.loadKg, ...(s.perHand ? { per_hand: true } : {}) } : {}),
  ...(s.reps !== null ? { reps: s.reps } : {}),
  ...(s.rir !== null ? { rir: s.rir } : {}),
  ...(s.seconds !== null ? { seconds: s.seconds } : {}),
  ...(s.meters !== null ? { meters: s.meters } : {}),
  ...(s.rounds !== null ? { rounds: s.rounds } : {}),
});

/** A workout as an assistant should read it: what was planned, what was done, and what the app would try next. */
function workoutOut(w: WorkoutView) {
  const s = w.session;
  return {
    today: w.today,
    trained_today: w.trained,
    ...(w.joinable ? { partner_is_training: w.joinable } : {}),
    session: s
      ? {
          date: s.date,
          open: s.open,
          finished: s.finished,
          plan: s.planName,
          ...(s.rating !== null ? { rating: s.rating } : {}),
          ...(s.note ? { note: s.note } : {}),
          exercises: s.exercises.map((e) => ({
            exercise: e.exercise.name,
            exercise_id: e.exercise.id,
            equipment: e.exercise.equipment,
            ...(e.prescription ? { prescription: e.prescription } : { off_plan: true }),
            ...(e.targetSets !== null ? { target_sets: e.targetSets } : {}),
            sets: e.sets.map(setOut),
            ...(e.last.length ? { last_time: { date: e.lastDate, sets: e.last.map(setOut) } } : {}),
            ...(s.open && e.suggestion.loadKg !== null ? { app_suggests: { load_kg: e.suggestion.loadKg, reps: e.suggestion.reps, ...(e.suggestion.note ? { why: e.suggestion.note } : {}) } } : {}),
            ...(e.goesUpTo !== null ? { goes_up_next_time_to_kg: e.goesUpTo } : {}),
          })),
        }
      : null,
    ...(s?.open
      ? {}
      : {
          start_offers: w.choices.map((c) => ({
            name: c.name,
            ...(c.dated ? { for_today: true } : {}),
            ...(c.next ? { next: true } : {}),
            ...(c.inRotation ? {} : { in_rotation: false }),
          })),
        }),
  };
}

/** A finished session as an assistant should read it: what a workout entered after the fact is answered with. */
function pastOut(s: PastSession) {
  return {
    session_id: s.id,
    date: s.date,
    open: s.open,
    plan: s.planName,
    ...(s.rating !== null ? { rating: s.rating } : {}),
    ...(s.note ? { note: s.note } : {}),
    exercises: s.exercises.map((e) => ({ exercise: e.exercise.name, exercise_id: e.exercise.id, equipment: e.exercise.equipment, sets: e.sets.map(setOut) })),
  };
}

async function zoneFor(user: User): Promise<string> {
  return (await lastZoneOf(user.id)) ?? ANCHOR_TZ;
}

/* ─── Questions back to the person (mcpspec.md §4.4) ─────────────────────── */

type LogItemChoice = PendingItem & { tz: string };
type DuplicateChoice = { printed: Printed; confirmed: boolean; gramsToLog: number | null; tz: string };

function questionFor(p: PendingItem): string {
  switch (p.reason) {
    case "no_match":
      return `Nothing in the library is called "${p.phrase}". Ask what it is, then answer with a food_id from search_foods, or add it with add_food first.`;
    case "ambiguous":
      return `"${p.phrase}" could be more than one food. Ask which, and answer with its food_id.`;
    case "needs_grams":
      return `How much does one ${p.phrase} weigh? Answer with grams_per_piece, which is remembered for next time, or grams for this once.`;
    case "who":
      return `Who ate the ${p.candidates[0]?.name ?? p.phrase}? The sentence didn't say. Ask, then answer with who: "me", "both" (split evenly) or "partner".`;
    case "draft":
      return `"${p.candidates[0]?.name ?? p.phrase}" is still a draft. Show its values (search_foods with include_drafts), confirm_food it on yes, then answer with its food_id.`;
  }
}

const requestId = z
  .string()
  .max(100)
  .optional()
  .describe("Optional. Repeating a request id returns the first result instead of writing again.");

export function mcpHandlerFor(user: User, client: Client) {
  const tz = () => zoneFor(user);
  const today = async () => dateIn(await tz());

  /** A write: retried calls with the same arguments within a minute return the first result (§10). */
  const write = (tool: string, args: { request_id?: string }, fn: () => Promise<unknown>) => {
    const { request_id, ...rest } = args;
    return run(() => once(user, tool, rest, request_id, fn));
  };

  async function logAfterAdd(food: ChatFood, grams: number | null, zone: string) {
    if (!grams) return;
    if (food.draft_id) {
      await addPendingLog(user.id, user.id, food.draft_id, { grams, tz: zone, source: "mcp", client });
    } else if (food.food_id) {
      await logEntry(user, user.id, { foodId: food.food_id, grams, source: "mcp", client, tz: zone });
    }
  }

  /** add_food's results, with a question token on anything that may already be in the library. */
  async function withQuestions(results: (ChatFood | { status: "invalid"; name: string; message: string })[], items: Printed[], confirmed: boolean, gramsToLog: number | null, zone: string) {
    return Promise.all(
      results.map(async (r, i) =>
        r.status === "possible_duplicate"
          ? {
              ...r,
              status: "needs_choice",
              token: await askChoice<DuplicateChoice>(user, client, "duplicate", { printed: items[i], confirmed, gramsToLog, tz: zone }),
              question: "Is it one of these? Answer with its food_id if so, or new_food: true if it's different.",
            }
          : r,
      ),
    );
  }

  return createMcpHandler(
    (server) => {
      /* ─── Context and guidance ─────────────────────────────────────────── */

      server.registerTool(
        "get_context",
        {
          title: "Today, in one call",
          description:
            "Call this first for any question about today. The caller's totals, target and what remains, with " +
            "today's entries; the partner's totals; the foods the caller logs most lately; what is in the " +
            "fridge; and how many drafts are waiting for a yes. All numbers are computed by Tummy.",
          inputSchema: z.object({}),
          annotations: { readOnlyHint: true, openWorldHint: false },
        },
        () =>
          run(async () => {
            const day = await getHealthDay(user, await today());
            const [me, partner, recent, { drafts }, fridge] = await Promise.all([
              dayOut(day, "me"),
              dayOut(day, "partner"),
              recentFoods(user),
              getLibrary(),
              fridgeOut(),
            ]);
            return {
              today: me,
              partner,
              recent_foods: recent.slice(0, 10).map((f) => ({ food_id: f.foodId, name: f.name, last_grams: f.grams })),
              fridge,
              drafts_waiting: drafts,
              before_advice: "Call get_guidelines and follow it.",
            };
          }),
      );

      server.registerTool(
        "get_guidelines",
        {
          title: "House rules for advice",
          description:
            "The person's guidance, with their live targets: standing rules, fasting, safety stops, how weight " +
            "is judged and shown, training notes, and the tone to use. Call this before giving any nutrition or " +
            "training advice, and follow it. who: 'me' (default) or 'partner'.",
          inputSchema: z.object({ who: z.enum(["me", "partner"]).default("me") }),
          annotations: { readOnlyHint: true, openWorldHint: false },
        },
        ({ who }) => run(async () => getGuidelines(user, who, await today())),
      );

      server.registerTool(
        "update_guidelines",
        {
          title: "Rewrite one section of the guidance",
          description:
            "Replaces one section of a person's guidance with new text, when the person asks for the change " +
            "(a new program, a new rule). Either person can edit either's. Send the whole new section, not a " +
            "diff. Targets aren't a section: they change through proposals.",
          inputSchema: z.object({
            who: z.enum(["me", "partner"]).default("me"),
            section: SectionSchema,
            text: z.string().min(1).max(4000),
            request_id: requestId,
          }),
          annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
        },
        (input) => write("update_guidelines", input, async () => updateGuideline(user, input.who, input.section, input.text)),
      );

      server.registerTool(
        "get_day",
        {
          title: "Get a day's food",
          description:
            "What was eaten on a day, with totals, target and what remains, all computed by Tummy. Use this " +
            "for past days; get_context covers today. Never add up numbers yourself or reuse ones from earlier " +
            "in the chat. who: 'me' (the caller, default) or 'partner' (totals only).",
          inputSchema: z.object({
            date: z.string().optional().describe("YYYY-MM-DD. Defaults to today in the caller's time zone."),
            who: z.enum(["me", "partner"]).default("me"),
          }),
          annotations: { readOnlyHint: true, openWorldHint: false },
        },
        ({ date, who }) =>
          run(async () => dayOut(await getHealthDay(user, isDate(date) ? date : await today()), who)),
      );

      /* ─── The fridge (healthspec.md §5.10) ─────────────────────────────── */

      server.registerTool(
        "get_fridge",
        {
          title: "What's in the fridge",
          description:
            "The food in the house right now, shared by both people, with the grams left of each. Logging a " +
            "food takes it out of the fridge on its own. Use this, with what remains today from get_context, " +
            "to answer 'what can I eat?' or 'what could we cook?': suggest only food that is actually here, " +
            "in amounts that are actually left.",
          inputSchema: z.object({}),
          annotations: { readOnlyHint: true, openWorldHint: false },
        },
        () => run(async () => ({ fridge: await fridgeOut() })),
      );

      server.registerTool(
        "stock_fridge",
        {
          title: "Put food in the fridge",
          description:
            "After shopping: adds grams of confirmed foods to the fridge. Nothing is logged as eaten. Each " +
            "item is a food_id from search_foods and the total grams bought (two 212g packs is 424). A food " +
            "that isn't in the library has to be added and confirmed with add_food first.",
          inputSchema: z.object({
            items: z.array(z.object({ food_id: z.number().int(), grams: z.number().positive().max(100_000) })).min(1).max(40),
            request_id: requestId,
          }),
          annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
        },
        (input) =>
          write("stock_fridge", input, async () => {
            for (const item of input.items) {
              await changeFridge(user, { foodId: item.food_id, kind: "stocked", grams: item.grams, client });
            }
            return { message: `Stocked ${input.items.length} food${input.items.length === 1 ? "" : "s"}.`, fridge: await fridgeOut() };
          }),
      );

      server.registerTool(
        "correct_fridge",
        {
          title: "Correct what the fridge thinks is there",
          description:
            "When the fridge has drifted from the house. change: 'set' makes it exactly `grams`; 'finished' " +
            "means none is left; 'discarded' means none is left because it was thrown out, not eaten. None " +
            "of these logs anything as eaten.",
          inputSchema: z.object({
            food_id: z.number().int(),
            change: z.enum(["set", "finished", "discarded"]),
            grams: z.number().min(0).max(100_000).optional().describe("Required for 'set'."),
            request_id: requestId,
          }),
          annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
        },
        (input) =>
          write("correct_fridge", input, async () => {
            if (input.change === "set" && input.grams === undefined) throw new Error("Set it to how many grams?");
            await changeFridge(user, { foodId: input.food_id, kind: input.change, grams: input.grams, client });
            return { fridge: await fridgeOut() };
          }),
      );

      /* ─── The food library ─────────────────────────────────────────────── */

      server.registerTool(
        "search_foods",
        {
          title: "Search the food library",
          description:
            "Confirmed foods whose name, Japanese name or alias contains the query, with per-100g values, " +
            "servings, and where the numbers came from. Search before adding a food or estimating anything: " +
            "never estimate macros for a food that's already here. With include_drafts, also lists drafts " +
            "waiting for a yes, from the app's Review screen or from a chat.",
          inputSchema: z.object({
            query: z.string().max(100).default(""),
            include_drafts: z.boolean().default(false),
          }),
          annotations: { readOnlyHint: true, openWorldHint: false },
        },
        ({ query, include_drafts }) =>
          run(async () => {
            const foods = await withSources(
              (await searchFoods(query)).slice(0, 25).map((f) => ({
                food_id: f.id,
                name: f.name,
                name_ja: f.nameJa,
                per_100g: f.per100,
                servings: f.servings,
                ...(f.reference ? { table_row: f.reference.name } : {}),
              })),
            );
            return include_drafts ? { foods, drafts: await draftsForChat() } : foods;
          }),
      );

      server.registerTool(
        "add_food",
        {
          title: "Add foods to the library",
          description:
            "Adds foods that aren't in the library yet (search_foods first). Two ways:\n" +
            "- `foods`: what you read off packaging the person showed you, one item per product. Copy the " +
            "label exactly as printed, for the basis printed (per 100g, per bag, per piece...). Don't convert " +
            "to per 100g and don't add servings up: Tummy does that. For a pack with no nutrition panel (meat, " +
            "fish) or loose produce, use kind 'estimate' with per-100g raw values and Tummy takes them from the " +
            "Japanese food table where it can.\n" +
            "- `name` alone ('squid, raw'): Tummy looks the food up and makes a draft.\n" +
            "Set `confirmed: true` only if the person has seen the values in this conversation and said yes; " +
            "for a batch, one yes for the whole set is fine. Even then, an item comes back as a draft when Tummy " +
            "has something new to show: warnings, or values it took from the food table. Show those to the " +
            "person, every warning included, and call confirm_food on yes. An item that may already be in the " +
            "library comes back as needs_choice: ask, and answer with resolve_choice.",
          inputSchema: z.object({
            foods: z.array(PrintedSchema).max(30).optional(),
            name: z.string().min(1).max(120).optional(),
            confirmed: z.boolean().default(false),
            grams_to_log: z
              .number()
              .positive()
              .max(10_000)
              .optional()
              .describe("With one food: also log this much for the caller, once it is confirmed."),
            request_id: requestId,
          }),
          annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
        },
        (input) =>
          write("add_food", input, async () => {
            const zone = await tz();
            const items = input.foods ?? [];
            const grams = input.grams_to_log ?? null;
            if (!items.length && !input.name) throw new Error("Pass foods read off a label, or a name.");
            if (grams && items.length + (input.name ? 1 : 0) !== 1) throw new Error("grams_to_log goes with exactly one food.");

            if (!items.length) {
              const id = await createNamedDraft(user, input.name!, client);
              after(() => readDraft(id));
              if (grams) await addPendingLog(user.id, user.id, id, { grams, tz: zone, source: "mcp", client });
              return {
                results: [{ status: "draft", draft_id: id, name: input.name }],
                message:
                  "Tummy is looking it up. In a few seconds, search_foods with include_drafts shows its values; " +
                  "show them to the person and call confirm_food on yes." +
                  (grams ? ` Then ${grams}g is logged.` : ""),
              };
            }

            const results: (ChatFood | { status: "invalid"; name: string; message: string })[] = [];
            for (const item of items) {
              try {
                results.push(await submitFromChat(user, client, item, { confirmed: input.confirmed, newFood: false }));
              } catch (err) {
                results.push({ status: "invalid", name: item.name, message: err instanceof Error ? err.message : "Couldn't add that." });
              }
            }
            const [only] = results;
            if (grams && only.status !== "invalid" && only.status !== "possible_duplicate") await logAfterAdd(only, grams, zone);
            return {
              results: await withQuestions(results, items, input.confirmed, grams, zone),
              ...(grams ? { today: await dayOut(await getHealthDay(user, dateIn(zone)), "me") } : {}),
            };
          }),
      );

      server.registerTool(
        "confirm_food",
        {
          title: "Confirm a draft food",
          description:
            "Saves a draft as confirmed, after the person has seen its values (and any warnings) and said yes. " +
            "Works on drafts from a chat or from photos taken in the app. Pass `corrections` for anything the " +
            "person changed, using the label's printed fields; on a pack or named food the macros are per 100g.",
          inputSchema: z.object({
            draft_id: z.number().int(),
            corrections: CorrectionSchema.default({}),
            request_id: requestId,
          }),
          annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
        },
        (input) =>
          write("confirm_food", input, async () => {
            const food = await confirmFromChat(user, client, input.draft_id, input.corrections);
            return {
              message: `Saved ${food.name} to the library.`,
              food: { food_id: food.id, name: food.name, per_100g: food.per100, servings: food.servings },
            };
          }),
      );

      server.registerTool(
        "update_food",
        {
          title: "Edit a food",
          description:
            "Edits a confirmed food: its names, aliases, servings ('1 piece = 9g'), default amount, or per-100g " +
            "values. Only when the person asks for the change. Past logs keep the values they were logged with.",
          inputSchema: z.object({
            food_id: z.number().int(),
            name: z.string().min(1).max(120).optional(),
            name_ja: z.string().max(120).nullable().optional(),
            brand: z.string().max(120).nullable().optional(),
            add_aliases: z.array(z.string().min(1).max(120)).max(10).optional(),
            add_servings: z
              .array(z.object({ label: z.string().min(1).max(40), grams: z.number().positive().max(100_000) }))
              .max(6)
              .optional()
              .describe("A serving with an existing label replaces it."),
            default_grams: z.number().positive().max(100_000).nullable().optional(),
            per_100g: z
              .object({
                kcal: z.number().min(0).max(1000),
                protein_g: z.number().min(0).max(100),
                fat_g: z.number().min(0).max(100),
                carbs_g: z.number().min(0).max(100),
              })
              .optional(),
            weight_basis: z.enum(["raw", "cooked", "as_packaged"]).optional(),
            request_id: requestId,
          }),
          annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
        },
        (input) =>
          write("update_food", input, async () => {
            const food = await getFood(input.food_id);
            if (!food) throw new Error("That food isn't in the library.");
            const added = new Map((input.add_servings ?? []).map((s) => [s.label.toLowerCase(), s]));
            const patch = FoodPatchSchema.parse({
              name: input.name ?? food.name,
              name_ja: input.name_ja === undefined ? food.nameJa : input.name_ja,
              brand: input.brand === undefined ? food.brand : input.brand,
              aliases: [...new Set([...food.aliases, ...(input.add_aliases ?? [])])],
              weight_basis: input.weight_basis ?? food.weightBasis,
              ...(input.per_100g ?? food.per100),
              default_grams: input.default_grams === undefined ? food.defaultGrams : input.default_grams,
              servings: [...food.servings.filter((s) => !added.has(s.label.toLowerCase())), ...added.values()],
            });
            const updated = await updateFood(food.id, patch);
            return {
              message: `Updated ${updated.name}.`,
              food: { food_id: updated.id, name: updated.name, per_100g: updated.per100, servings: updated.servings, aliases: updated.aliases },
            };
          }),
      );

      /* ─── Logging ──────────────────────────────────────────────────────── */

      server.registerTool(
        "log_food",
        {
          title: "Log food",
          description:
            "The main way to log. Pass `text`: the caller's own words, exactly as they said them ('just had 1 " +
            "shoyu senbei', 'we split a bag of chips', 'usual lunch', 'undo that', 'actually that was 2'). " +
            "Never pass calories or macros: Tummy computes them. Clear matches are logged at once; anything " +
            "uncertain comes back under needs_choice, each with a question and a token (including who ate it, " +
            "when the words don't say: pass them as said, 'I had', 'we split', and don't add a subject they didn't use). Ask the person, then " +
            "answer with resolve_choice. Quote the result's message.",
          inputSchema: z.object({ text: z.string().min(1).max(500), request_id: requestId }),
          annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
        },
        (input) =>
          write("log_food", input, async () => {
            const zone = await tz();
            const r = await quickLog(user, input.text, { tz: zone, source: "mcp", client });
            const choices = await Promise.all(
              r.pending.map(async (p) => ({
                token: await askChoice<LogItemChoice>(user, client, "log_item", { ...p, tz: zone }),
                phrase: p.phrase,
                reason: p.reason,
                question: questionFor(p),
                candidates: p.candidates.map((c) => ({ food_id: c.id, name: c.name, name_ja: c.nameJa })),
              })),
            );
            return {
              status: choices.length ? "needs_choice" : "logged",
              message: r.message,
              logged: r.logged.map((l) => ({ entry_id: l.entryId, food: l.name, grams: l.grams, kcal: l.kcal, shared: l.shared })),
              ...(choices.length ? { needs_choice: choices } : {}),
              today: await dayOut(r.day, "me"),
            };
          }),
      );

      server.registerTool(
        "log_food_items",
        {
          title: "Log foods by id",
          description:
            "For when you already have food ids from search_foods: each item with grams, or a serving name and " +
            "a count ('piece', 3). `shared` logs each item for both people, split by `my_share` (half each by " +
            "default). Prefer log_food with the person's words whenever you can.",
          inputSchema: z.object({
            items: z
              .array(
                z.object({
                  food_id: z.number().int(),
                  grams: z.number().positive().max(10_000).optional(),
                  serving: z.string().max(40).optional(),
                  count: z.number().positive().max(100).optional(),
                }),
              )
              .min(1)
              .max(20),
            shared: z.boolean().default(false),
            my_share: z.number().min(0).max(1).default(0.5),
            request_id: requestId,
          }),
          annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
        },
        (input) =>
          write("log_food_items", input, async () => {
            const zone = await tz();
            // Work out every amount before writing anything, so one bad item logs nothing.
            const planned = [];
            for (const item of input.items) {
              const food = await getFood(item.food_id);
              if (!food) throw new Error(`No confirmed food has id ${item.food_id}.`);
              let grams = item.grams;
              if (!grams && item.serving) {
                const s = food.servings.find((x) => x.label.toLowerCase() === item.serving!.toLowerCase());
                if (!s) throw new Error(`${food.name} has no "${item.serving}" serving. It has: ${food.servings.map((x) => x.label).join(", ") || "none"}.`);
                grams = s.grams * (item.count ?? 1);
              }
              if (!grams) throw new Error(`How much ${food.name}? Pass grams, or a serving and count.`);
              planned.push({ food, grams });
            }
            const logged = [];
            for (const { food, grams } of planned) {
              const base = { foodId: food.id, source: "mcp" as const, client, tz: zone };
              if (input.shared) {
                const { mine, theirs } = await logShared(user, { ...base, myGrams: grams * input.my_share, partnerGrams: grams * (1 - input.my_share) });
                logged.push({ food: food.name, my_grams: mine?.grams ?? 0, partner_grams: theirs?.grams ?? 0, kcal: mine?.macros.kcal ?? 0 });
              } else {
                const e = await logEntry(user, user.id, { ...base, grams });
                logged.push({ entry_id: e.id, food: e.name, grams: e.grams, kcal: e.macros.kcal });
              }
            }
            return { logged, today: await dayOut(await getHealthDay(user, dateIn(zone)), "me") };
          }),
      );

      server.registerTool(
        "resolve_choice",
        {
          title: "Answer a question a tool asked",
          description:
            "Answers a needs_choice from log_food or add_food, after asking the person. Pass the token and the " +
            "answer: food_id (which food it was), and for an amount grams_per_piece (remembered as the food's " +
            "piece weight) or grams (this time only). For a possible duplicate from add_food: food_id if it's " +
            "that food, or new_food: true if it's different. A token works once and lasts 30 minutes.",
          inputSchema: z.object({
            token: z.string().min(1).max(40),
            food_id: z.number().int().optional(),
            grams: z.number().positive().max(10_000).optional(),
            grams_per_piece: z.number().positive().max(5_000).optional(),
            who: z.enum(["me", "both", "partner"]).optional().describe("For a question about who ate it."),
            new_food: z.boolean().optional(),
            request_id: requestId,
          }),
          annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
        },
        (input) =>
          write("resolve_choice", input, async () => {
            const asked = await openChoice<LogItemChoice | DuplicateChoice>(user, input.token);

            if (asked.kind === "log_item") {
              const p = asked.payload as LogItemChoice;
              const foodId = input.food_id ?? (p.candidates.length === 1 ? p.candidates[0].id : null);
              if (!foodId) throw new Error("Which food? Pass its food_id.");
              if (p.reason === "who" && !input.who) throw new Error('Who ate it? Pass who: "me", "both" or "partner".');
              // "An hour ago" meant an hour before it was said, not before it was answered.
              const waited = Math.round((Date.now() - asked.askedAt.getTime()) / 60_000);
              const { entry, day } = await resolvePending(
                user,
                {
                  phrase: p.phrase,
                  foodId,
                  quantity: p.quantity,
                  unit: p.unit,
                  minutesAgo: (p.minutesAgo ?? 0) + waited || null,
                  gramsPerPiece: input.grams_per_piece ?? null,
                  grams: input.grams ?? p.grams ?? null,
                  shared: p.shared,
                  who: input.who,
                },
                { tz: p.tz, source: "mcp", client },
              );
              await closeChoice(input.token);
              return {
                message: `Added ${entry.name} · ${entry.macros.kcal} kcal.`,
                logged: [{ entry_id: entry.id, food: entry.name, grams: entry.grams, ...entry.macros }],
                today: await dayOut(day, "me"),
              };
            }

            const d = asked.payload as DuplicateChoice;
            if (input.new_food) {
              const food = await submitFromChat(user, client, d.printed, { confirmed: d.confirmed, newFood: true });
              await logAfterAdd(food, d.gramsToLog, d.tz);
              await closeChoice(input.token);
              return { result: food };
            }
            if (!input.food_id) throw new Error("Is it an existing food (food_id) or a new one (new_food: true)?");
            const existing = await getFood(input.food_id);
            if (!existing) throw new Error("That food isn't in the library.");
            // The name just used for it is worth keeping, for voice.
            await learnAlias(existing.id, d.printed.name);
            if (d.gramsToLog) await logEntry(user, user.id, { foodId: existing.id, grams: d.gramsToLog, source: "mcp", client, tz: d.tz });
            await closeChoice(input.token);
            return {
              message: `It's ${existing.name}, already in the library. Nothing new was added.` + (d.gramsToLog ? ` Logged ${d.gramsToLog}g.` : ""),
              food: { food_id: existing.id, name: existing.name, per_100g: existing.per100, servings: existing.servings },
            };
          }),
      );

      server.registerTool(
        "edit_entry",
        {
          title: "Change a logged entry",
          description:
            "Changes the grams or the date of one of the caller's entries (entry ids come from get_context or " +
            "get_day). The macros follow from the grams. For 'actually that was 2' just after logging, log_food " +
            "with those words works too.",
          inputSchema: z.object({
            entry_id: z.number().int(),
            grams: z.number().positive().max(100_000).optional(),
            date: z.string().optional().describe("YYYY-MM-DD, to move a late-night entry to the day it belongs to."),
            request_id: requestId,
          }),
          annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
        },
        (input) =>
          write("edit_entry", input, async () => {
            if (input.grams === undefined && input.date === undefined) throw new Error("Change the grams, the date, or both.");
            if (input.date !== undefined && !isDate(input.date)) throw new Error("That date doesn't look right.");
            await updateEntry(user, input.entry_id, { grams: input.grams, localDate: input.date });
            return { message: "Changed.", today: await dayOut(await getHealthDay(user, await today()), "me") };
          }),
      );

      server.registerTool(
        "delete_entry",
        {
          title: "Delete a logged entry",
          description:
            "Deletes one of the caller's entries. For a shared meal it deletes only the caller's half, unless " +
            "both: true, which removes the partner's half too. Only when the person asks.",
          inputSchema: z.object({ entry_id: z.number().int(), both: z.boolean().default(false), request_id: requestId }),
          annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
        },
        (input) =>
          write("delete_entry", input, async () => {
            const removed = await deleteEntry(user, input.entry_id, input.both);
            if (!removed.length) throw new Error("That entry isn't one of yours, or it's already gone.");
            return {
              message: removed.length > 1 ? `Removed ${removed[0]} from both days.` : `Removed ${removed[0]}.`,
              today: await dayOut(await getHealthDay(user, await today()), "me"),
            };
          }),
      );

      server.registerTool(
        "undo_last",
        {
          title: "Undo the last log",
          description:
            "Removes the caller's most recent log from the last 10 minutes (every food in it). A second call " +
            "within a minute is treated as a retry and removes nothing more; to remove two logs, use delete_entry.",
          inputSchema: z.object({ request_id: requestId }),
          annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
        },
        (input) =>
          write("undo_last", input, async () => {
            const removed = await undoLast(user);
            return { message: removed.length ? `Removed ${removed.join(", ")}.` : "Nothing recent to remove." };
          }),
      );

      /* ─── Training plans (healthspec.md §7.1) ──────────────────────────── */

      const whose = z
        .enum(["me", "partner"])
        .default("me")
        .describe("Whose plans. Either person may read or write the other's.");
      const owner = async (who: "me" | "partner") => (who === "partner" ? partnerOf(user) : user);
      const createMissing = z
        .boolean()
        .optional()
        .describe("Set only after the person has seen the new exercise names and said yes. Without it, an unknown exercise saves nothing.");
      const routinesOut = async (who: "me" | "partner") => {
        const person = await owner(who);
        const view = await getRoutines(person, await today());
        return {
          whose: person.displayName,
          rotation: view.routines.filter((p) => p.inRotation).map(planOut),
          next_in_rotation: view.next,
          out_of_rotation: view.routines.filter((p) => !p.inRotation).map(planOut),
          ...(view.dated ? { dated_plan_today: planOut(view.dated) } : {}),
        };
      };

      server.registerTool(
        "list_exercises",
        {
          title: "The exercise list",
          description:
            "Every exercise the app knows, shared by both people, with its other names and its equipment. Call " +
            "this before writing a plan and use these names: a plan that names an exercise in a new way would " +
            "otherwise split its history in two. Equipment decides how a load is counted: barbell and machine " +
            "loads are the total including the 20 kg bar; dumbbell and kettlebell loads are per hand including " +
            "the 2.5 kg handle, unless the exercise's perHand says otherwise; a bodyweight load is the weight " +
            "added. An exercise filed wrongly is corrected with update_exercise.",
          inputSchema: z.object({ query: z.string().max(120).optional().describe("Part of a name. Omit for all.") }),
          annotations: { readOnlyHint: true, openWorldHint: false },
        },
        (input) => run(async () => ({ exercises: await listExercises(input.query) })),
      );

      server.registerTool(
        "update_exercise",
        {
          title: "Correct an exercise",
          description:
            "Corrects an exercise in the shared list: its equipment, the kind of set it takes, whether its load is " +
            "per hand, and its other names. Send only what changes. Use it when an exercise was filed wrongly, " +
            "such as a kettlebell snatch saved with equipment 'other'. The list is shared, so the change is for " +
            "both people. Changing equipment or per_hand changes how loads are read, including the sets already " +
            "logged: they are brought along, and the result says how many, so tell the person. The numbers " +
            "themselves are never changed. Changing kind does not convert old sets: they keep the kind they " +
            "were logged with. Only when the person asks, or agrees after you point out the mislabel.",
          inputSchema: z.object({
            exercise: z.string().min(1).max(120).describe("The exercise's name or one of its other names, as list_exercises gives it."),
            equipment: z.enum(EQUIPMENT).optional().describe("barbell and machine loads are totals; dumbbell and kettlebell loads are per hand; a bodyweight load is the weight added."),
            kind: z.enum(EXERCISE_KINDS).optional().describe("What a set is measured in: load_reps, time (seconds), distance (meters) or rounds."),
            per_hand: z
              .boolean()
              .nullable()
              .optional()
              .describe("Overrides what the equipment says: false for one dumbbell or kettlebell held in both hands (goblet squat, two-handed swing), true for a load held in each hand. null goes back to the equipment's answer."),
            aliases: z.array(z.string().min(1).max(120)).max(20).optional().describe("The full list of other names, replacing the current one. Read the current list from list_exercises first and send it back with the change."),
            request_id: requestId,
          }),
          annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
        },
        (input) =>
          write("update_exercise", input, async () => {
            const found = (await listExercises()).find((e) => [e.name, ...e.aliases].some((n) => n.toLowerCase() === input.exercise.toLowerCase()));
            if (!found) throw new Error(`No exercise is called exactly "${input.exercise}". Check list_exercises.`);
            const r = await updateExercise(found.id, { equipment: input.equipment, kind: input.kind, perHand: input.per_hand, aliases: input.aliases });
            const sets = (n: number) => `${n} set${n === 1 ? "" : "s"}`;
            // What a logged number means under an exercise: this, not the equipment's name, is what a change can alter.
            const read = (e: { equipment: string; perHand: boolean }) => (e.perHand ? "per hand" : e.equipment === "bodyweight" ? "the weight added to bodyweight" : "the total");
            const differently = r.pastSets > 0 && read(found) !== read(r.exercise);
            const said = [
              `Changed ${r.exercise.name}.`,
              !r.pastSets
                ? "It has no sets logged yet, so nothing already logged is affected."
                : differently
                  ? `The loads of its ${sets(r.pastSets)} already logged (both people together) will now be read as ${read(r.exercise)}; until now they were read as ${read(found)}. The numbers themselves are unchanged. Tell the person.`
                  : `The loads of its ${sets(r.pastSets)} already logged are read as before: ${read(r.exercise)}.`,
              r.kindChanged ? `Those past sets keep the kind they were logged with; only new sets are ${r.exercise.kind} sets.` : "",
            ];
            return { message: said.filter(Boolean).join(" "), exercise: r.exercise, past_sets: r.pastSets, past_sets_read_differently: differently ? r.pastSets : 0 };
          }),
      );

      server.registerTool(
        "list_routines",
        {
          title: "Routines and what's next",
          description:
            "A person's routines in rotation order, which one the rotation says is next, and today's dated plan " +
            "if one was pushed (it wins over the rotation today). out_of_rotation lists routines the person keeps " +
            "but which are never next: conditioning, a deload, a one-off. They are started by name only; never " +
            "offer one as what comes next. Read this before replacing a routine.",
          inputSchema: z.object({ whose }),
          annotations: { readOnlyHint: true, openWorldHint: false },
        },
        (input) => run(() => routinesOut(input.whose)),
      );

      server.registerTool(
        "push_routine",
        {
          title: "Save a routine",
          description:
            "Creates a routine, or replaces the routine of the same name: 'Upper A', 'Lower B'. A routine has no " +
            "date; the app offers the next one in the rotation each time the person starts a workout. Replacing " +
            "one keeps every set already logged. For a routine that should exist but never be offered as next " +
            "(conditioning, a deload, a one-off), send in_rotation: false. The gym loads in these steps: barbell 2.5 kg total, dumbbells " +
            "2.5 kg per hand from 2.5 to 20 kg, weighted bodyweight 1.25 kg. The app raises loads on its own by " +
            "one step when every working set reaches rep_max, and never lowers them: to deload, or to add load " +
            "to a bodyweight exercise, push the routine again with new start loads. Keep each exercise's " +
            "prescription exactly as written in the plan.",
          inputSchema: PlanInput.extend({
            whose,
            position: z.number().int().min(1).max(20).optional().describe("Place in the rotation, from 1. A new routine goes last by default."),
            in_rotation: z
              .boolean()
              .optional()
              .describe("false keeps the routine out of the rotation: it can be started by name but is never next, and doing it doesn't move the rotation on. Left out, a new routine is in the rotation and a replaced one keeps what it had. To change only this, use set_routine_rotation."),
            create_missing: createMissing,
            request_id: requestId,
          }),
          annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
        },
        (input) =>
          write("push_routine", input, async () => {
            const { whose: who, position, in_rotation, create_missing, ...plan } = input;
            const result = await pushPlan(user, await owner(who), plan, { position, inRotation: in_rotation, createMissing: create_missing, client });
            if (result.status !== "saved") return result;
            return { status: "saved", created_exercises: result.created_exercises, ...(await routinesOut(who)) };
          }),
      );

      server.registerTool(
        "push_session_plan",
        {
          title: "Save a plan for one day",
          description:
            "A plan for one date, for a deload or a swap. It replaces the rotation on that day only and is not " +
            "used again. Name the routine it stands in for so the rotation moves on as if that routine had been " +
            "done. Pushing again for the same date replaces it. Same structure and load rules as push_routine.",
          inputSchema: PlanInput.extend({
            whose,
            date: z.string().refine(isDate, "YYYY-MM-DD").describe("The day it is for, YYYY-MM-DD."),
            stands_in_for: z.string().max(60).optional().describe("The name of the routine this replaces that day."),
            create_missing: createMissing,
            request_id: requestId,
          }),
          annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
        },
        (input) =>
          write("push_session_plan", input, async () => {
            const { whose: who, date, stands_in_for, create_missing, ...plan } = input;
            const result = await pushPlan(user, await owner(who), plan, { date, standsInFor: stands_in_for, createMissing: create_missing, client });
            return result.status === "saved" ? { ...result, plan: planOut(result.plan) } : result;
          }),
      );

      server.registerTool(
        "set_routine_rotation",
        {
          title: "Put a routine in or out of the rotation",
          description:
            "Changes only whether a routine is part of the rotation, leaving its exercises alone. in_rotation: " +
            "false keeps the routine, and it can still be started by name, but it is never offered as next and " +
            "doing it doesn't move the rotation on: for kettlebell conditioning, a deload, a one-off. true puts " +
            "it back at its old place.",
          inputSchema: z.object({ whose, name: z.string().min(1).max(60), in_rotation: z.boolean(), request_id: requestId }),
          annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
        },
        (input) =>
          write("set_routine_rotation", input, async () => {
            const person = await owner(input.whose);
            await setInRotation(person, input.name, input.in_rotation);
            return { message: `${input.name} is ${input.in_rotation ? "in" : "out of"} ${person.displayName}'s rotation.`, ...(await routinesOut(input.whose)) };
          }),
      );

      server.registerTool(
        "remove_routine",
        {
          title: "Remove a routine",
          description:
            "Removes a routine by name, for good. Sets logged under it are kept. Only when the person asks for it " +
            "directly. To keep a routine but stop it being offered as next, use set_routine_rotation instead.",
          inputSchema: z.object({ whose, name: z.string().min(1).max(60), request_id: requestId }),
          annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
        },
        (input) =>
          write("remove_routine", input, async () => {
            await removeRoutine(await owner(input.whose), input.name);
            return { message: `Removed ${input.name}.`, ...(await routinesOut(input.whose)) };
          }),
      );

      /* ─── The workout itself (healthspec.md §7.4) ──────────────────────── */

      const workoutOf = async (who: "me" | "partner") => {
        const person = await owner(who);
        return { whose: person.displayName, ...workoutOut(await getWorkout(person, await today())) };
      };
      const forWhom = whose.describe(
        "Whose workout. Either person can start, log, correct and finish for the other: 'partner' when the caller reports what their partner did.",
      );
      const setFields = {
        load_kg: z.number().min(0).max(1000).optional().describe("Barbell or machine: the total including the 20 kg bar. Dumbbell: per hand including the 2.5 kg handle. Bodyweight: the weight added, 0 for none."),
        reps: z.number().int().min(0).max(1000).optional(),
        rir: z.number().min(0).max(20).optional().describe("Reps in reserve, only if the person said."),
        warmup: z.boolean().optional().describe("True for a warm-up set. It is kept but doesn't count toward the plan or progression."),
        seconds: z.number().min(0).max(36000).optional().describe("For a timed exercise: a hang, a plank."),
        meters: z.number().min(0).max(100000).optional().describe("For a carry."),
        rounds: z.number().min(0).max(1000).optional().describe("For an EMOM or a rounds-based finisher."),
      };
      const toSetInput = (exerciseId: number, s: { load_kg?: number; reps?: number; rir?: number; warmup?: boolean; seconds?: number; meters?: number; rounds?: number }) => ({
        exerciseId,
        loadKg: s.load_kg,
        reps: s.reps,
        rir: s.rir,
        warmup: s.warmup,
        seconds: s.seconds,
        meters: s.meters,
        rounds: s.rounds,
      });

      server.registerTool(
        "get_workout",
        {
          title: "Today's workout",
          description:
            "A person's workout: the open session, or the one done today, with every exercise, the sets logged, " +
            "last time's sets and the load the app suggests next. When no session is open it lists what Start " +
            "workout would offer. Call this before logging sets or talking about how training went.",
          inputSchema: z.object({ whose: forWhom }),
          annotations: { readOnlyHint: true, openWorldHint: false },
        },
        (input) => run(() => workoutOf(input.whose)),
      );

      const pastDate = z
        .string()
        .refine(isDate, "YYYY-MM-DD")
        .optional()
        .describe(
          `Only for a workout that already happened on an earlier day: that day, YYYY-MM-DD, in the person's own calendar (get_workout gives today's date; work 'yesterday' out from it). Up to ${BACKDATE_DAYS} days back, never ahead. Leave out for a workout happening now.`,
        );
      const exerciseNamed = async (name: string) => {
        const matches = (await listExercises()).filter((e) => [e.name, ...e.aliases].some((n) => n.toLowerCase() === name.toLowerCase()));
        if (matches.length === 1) return matches[0];
        const near = await listExercises(name);
        throw new Error(
          `No exercise is called exactly "${name}". ${near.length ? `Did they mean: ${near.slice(0, 5).map((e) => e.name).join(", ")}?` : "Check list_exercises."} Ask rather than guess.`,
        );
      };
      const pastResult = async (person: User, sessionId: number, message: string) => {
        const session = await getSession(person, sessionId);
        return {
          message,
          whose: person.displayName,
          session_id: sessionId,
          past_session: session ? pastOut(session) : null,
          next_step: `This session is finished and belongs to its own date. Add each further exercise with log_sets and session_id: ${sessionId} (no date). Correct a set with edit_set, delete_set or move_sets by its set_id.`,
        };
      };

      server.registerTool(
        "start_workout",
        {
          title: "Start or join a workout",
          description:
            "Starts a person's workout, or joins the one the other has open. `plan` is the name of one of " +
            "that person's routines, or omitted to use today's dated plan if there is one and otherwise the next " +
            "routine in the rotation. no_plan: true starts with no plan. Only when the person asks to start.\n\n" +
            "TO LOG A WORKOUT FROM AN EARLIER DAY (\"I did Lower A yesterday\"): call this with `date` set to that " +
            "day and `plan` set to the routine they did (or no_plan: true), so the rotation moves on as it would " +
            "have. It makes a session on that date that is already finished: it never shows as in progress, " +
            "and a workout open today is left alone. It returns a session_id; then call log_sets once per " +
            `exercise with that session_id. The date can be up to ${BACKDATE_DAYS} days back and never in the future. If ` +
            "that person already has a session on that date the call is refused and names its session_id: add " +
            "to that one with log_sets and session_id rather than making a second. Never write a past workout " +
            "into a note instead: only logged sets count in exercise history and progression.",
          inputSchema: z.object({
            whose: forWhom,
            plan: z.string().max(60).optional().describe("A routine's name, in the rotation or out of it. With a past `date`, give this or no_plan: nothing is assumed for a day gone by."),
            no_plan: z.boolean().optional(),
            date: pastDate,
            request_id: requestId,
          }),
          annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
        },
        (input) =>
          write("start_workout", input, async () => {
            const person = await owner(input.whose);
            const now = await today();
            if (input.date && input.date !== now) {
              // A day gone by: the plan is named, since "next in the rotation" is about today.
              const view = await getRoutines(person, input.date);
              const plans = [...(view.dated ? [view.dated] : []), ...view.routines];
              const plan = input.plan ? plans.find((p) => p.name.toLowerCase() === input.plan!.toLowerCase()) : undefined;
              if (input.plan && !input.no_plan && !plan) throw new Error(`No routine called ${input.plan}. The choices are: ${plans.map((p) => p.name).join(", ") || "none"}.`);
              if (!plan && !input.no_plan) {
                throw new Error(`Which routine was it on ${input.date}? Send plan (${plans.map((p) => p.name).join(", ") || "there are no routines"}) or no_plan: true. Nothing was written.`);
              }
              const id = await pastSession(person, now, await tz(), { date: input.date, planId: input.no_plan ? null : plan!.id });
              return pastResult(person, id, `Made ${person.displayName}'s ${input.no_plan ? "workout" : plan!.name} on ${input.date}, already finished, with no sets yet.`);
            }
            const live = await getWorkout(person, now);
            // With nothing named, the dated plan or the rotation's next; never a routine kept out of the rotation.
            const choice = input.no_plan
              ? null
              : input.plan
                ? live.choices.find((c) => c.name.toLowerCase() === input.plan!.toLowerCase())
                : (live.choices.find((c) => c.next) ?? null);
            if (choice === undefined) throw new Error(`No routine called ${input.plan}. The choices are: ${live.choices.map((c) => c.name).join(", ") || "none"}.`);
            await startWorkout(person, now, choice?.id ?? null);
            return workoutOf(input.whose);
          }),
      );

      server.registerTool(
        "log_sets",
        {
          title: "Log sets",
          description:
            "Logs sets of one exercise into a person's open workout, in the order given. Name the exercise as " +
            "get_workout or list_exercises does; an exercise that isn't in today's plan is added to this session " +
            "only. Log what the person says they did, never the plan's numbers. If no workout is open, " +
            "start_workout first.\n\n" +
            "FOR A WORKOUT FROM AN EARLIER DAY, do not start one today. Either send session_id (from " +
            "start_workout with a date, or from an earlier log_sets result) to add to that finished session, or " +
            "send `date` alone to make a finished session with no plan on that day and log into it; the result " +
            "gives its session_id, which every later call for that workout must use. A `date` on which the " +
            "person already has a session is refused, naming its session_id, so the same workout told twice " +
            `is not logged twice. Up to ${BACKDATE_DAYS} days back, never ahead. Sets logged this way are stamped on that day, in ` +
            "the order given, and count in exercise history and progression like any others.",
          inputSchema: z.object({
            whose: forWhom,
            exercise: z.string().min(1).max(120).describe("The exercise's name or one of its other names."),
            sets: z.array(z.object(setFields)).min(1).max(20),
            said: z.string().max(500).optional().describe("The person's own words, kept with the sets."),
            date: pastDate,
            session_id: z
              .number()
              .int()
              .optional()
              .describe("A finished session to add these sets to: the explicit way to add to a day that already has a session. Not for the workout open now. Send this or date, not both."),
            request_id: requestId,
          }),
          annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
        },
        (input) =>
          write("log_sets", input, async () => {
            const exercise = await exerciseNamed(input.exercise);
            const person = await owner(input.whose);
            const now = await today();
            if (input.session_id !== undefined && input.date) throw new Error("Send session_id or date, not both. Nothing was logged.");
            // The whole list is checked first, so a bad set leaves nothing half-logged and no empty session on a past day.
            for (const s of input.sets) await checkSet(toSetInput(exercise.id, s));
            const past =
              input.session_id !== undefined
                ? await pastSession(person, now, await tz(), { sessionId: input.session_id })
                : input.date && input.date !== now
                  ? await pastSession(person, now, await tz(), { date: input.date, planId: null })
                  : undefined;
            for (const s of input.sets) {
              await logSet(person, toSetInput(exercise.id, s), { source: "mcp", client, inputText: input.said, enteredBy: user, pastSessionId: past });
            }
            const message = `Logged ${input.sets.length} set${input.sets.length === 1 ? "" : "s"} of ${exercise.name} for ${person.displayName}`;
            if (past !== undefined) return pastResult(person, past, `${message}, in the finished session on its own date.`);
            return { message: `${message}.`, ...(await workoutOf(input.whose)) };
          }),
      );

      server.registerTool(
        "edit_set",
        {
          title: "Correct a set",
          description:
            "Changes a set's numbers, by set_id from get_workout, get_exercise_history or a log_sets result, for the person whose set it is. " +
            "Send only the fields that change. A set logged under the wrong exercise is moved with move_sets, not edited.",
          inputSchema: z.object({ whose: forWhom, set_id: z.number().int(), ...setFields, request_id: requestId }),
          annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
        },
        (input) =>
          write("edit_set", input, async () => {
            const { exerciseId: _unused, ...patch } = toSetInput(0, input);
            void _unused;
            await updateSet(await owner(input.whose), input.set_id, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)));
            return workoutOf(input.whose);
          }),
      );

      server.registerTool(
        "delete_set",
        {
          title: "Remove a set",
          description: "Removes a set, by set_id from get_workout, for the same person get_workout was read for. Only when the person asks.",
          inputSchema: z.object({ whose: forWhom, set_id: z.number().int(), request_id: requestId }),
          annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
        },
        (input) =>
          write("delete_set", input, async () => {
            await deleteSet(await owner(input.whose), input.set_id);
            return workoutOf(input.whose);
          }),
      );

      server.registerTool(
        "move_sets",
        {
          title: "Move sets to another exercise",
          description:
            "Re-points one or more logged sets at a different exercise, for sets logged under the wrong name. " +
            "Each set keeps its session, its place in the order, the time it was logged and its numbers; only " +
            "the exercise changes, so both exercises' histories come out right. Use this instead of logging the " +
            "sets again and deleting the old ones, which loses when they were done. set_ids come from " +
            "get_workout, get_exercise_history or a log_sets result, and must all belong to the person named " +
            "by `whose`. All of them move or none do. If the two exercises count load differently (per hand or " +
            "total), the result says how many sets are now read the other way.",
          inputSchema: z.object({
            whose: forWhom,
            set_ids: z.array(z.number().int()).min(1).max(50),
            to_exercise: z.string().min(1).max(120).describe("The exercise the sets belong to: its name or one of its other names, as list_exercises gives it."),
            request_id: requestId,
          }),
          annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
        },
        (input) =>
          write("move_sets", input, async () => {
            const to = await exerciseNamed(input.to_exercise);
            const person = await owner(input.whose);
            const r = await moveSets(person, input.set_ids, to.id);
            const n = r.moved.length;
            return {
              message:
                `Moved ${n} set${n === 1 ? "" : "s"} of ${person.displayName}'s to ${r.to.name}, each at its original time.` +
                (r.reread ? ` ${r.reread} of them ${r.reread === 1 ? "has its load" : "have their loads"} now read as ${r.to.perHand ? "per hand" : "a total"}, as ${r.to.name} counts it; the numbers are unchanged.` : ""),
              moved: r.moved.map((m) => ({ set_id: m.id, date: m.date, from: m.from, to: r.to.name })),
            };
          }),
      );

      server.registerTool(
        "finish_workout",
        {
          title: "Finish the workout",
          description: "The caller's Finish: an optional rating out of 10 and a note. Only when the person says they're done.",
          inputSchema: z.object({ whose: forWhom, rating: z.number().int().min(0).max(10).optional(), note: z.string().max(1000).optional(), request_id: requestId }),
          annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
        },
        (input) =>
          write("finish_workout", input, async () => {
            await finishWorkout(await owner(input.whose), { rating: input.rating, note: input.note });
            return workoutOf(input.whose);
          }),
      );

      server.registerTool(
        "get_exercise_history",
        {
          title: "An exercise over time",
          description:
            "Every set of one exercise for one person, newest day first, warm-ups marked, each with its set_id. " +
            "A workout entered afterwards for an earlier day appears under that day. Read this before changing a " +
            "routine's loads or rep ranges.",
          inputSchema: z.object({
            whose,
            exercise: z.string().min(1).max(120),
            since: z.string().refine(isDate, "YYYY-MM-DD").optional().describe("Only days on or after this date."),
          }),
          annotations: { readOnlyHint: true, openWorldHint: false },
        },
        (input) =>
          run(async () => {
            const found = (await listExercises()).find((e) => [e.name, ...e.aliases].some((n) => n.toLowerCase() === input.exercise.toLowerCase()));
            if (!found) throw new Error(`No exercise is called exactly "${input.exercise}". Check list_exercises.`);
            const days = await exerciseHistory(await owner(input.whose), found.id, input.since ?? null);
            return { exercise: found.name, equipment: found.equipment, days: days.map((d) => ({ date: d.date, sets: d.sets.map(setOut) })) };
          }),
      );

      /* ─── Runs (healthspec.md §7.6) ────────────────────────────────────── */

      const runOut = (r: Awaited<ReturnType<typeof recentRuns>>[number]) => ({
        run_id: r.id,
        date: r.date,
        distance_km: r.km,
        moving_time_seconds: r.seconds,
        kcal_burned: r.kcal,
        kcal_from: r.kcalFrom === "strava" ? "Strava's figure" : "estimated from body weight and distance",
        kcal_added_to_target: r.added,
        name: r.name,
      });

      server.registerTool(
        "log_run",
        {
          title: "Log a run",
          description:
            "Records one run, usually read off a Strava screenshot the person shared. 65% of its calories are added to " +
            "that day's calorie target (as carbohydrate); the rest is rest and compensation, so don't tell the person to eat back the full figure. Give the calories only if Strava printed them; without " +
            "them the server estimates from the person's latest weigh-in and the distance. Only runs: not walks, " +
            "rides or lifting. Sending the same run twice does not double it. Returns the day's new target.",
          inputSchema: z.object({
            whose: whose.describe("Whose run. 'partner' when the caller shares their partner's screenshot."),
            date: z.string().refine(isDate, "YYYY-MM-DD").describe("The day it was run, YYYY-MM-DD. Work out 'Today' and 'Yesterday' on the screenshot from today's date."),
            distance_km: z.number().positive().max(500).describe("Kilometres. Convert miles."),
            moving_time_seconds: z.number().int().positive().max(200_000).optional(),
            kcal: z.number().min(0).max(20_000).optional().describe("Calories as Strava shows them. Leave out if not shown; never estimate."),
            name: z.string().max(120).optional().describe("The activity's title, e.g. 'Morning Run'."),
            request_id: requestId,
          }),
          annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
        },
        (input) =>
          write("log_run", input, async () => {
            const person = await owner(input.whose);
            const run = await logRun(
              person,
              await today(),
              { date: input.date, km: input.distance_km, seconds: input.moving_time_seconds, kcal: input.kcal, name: input.name },
              { source: "mcp", client, enteredBy: user },
            );
            return {
              message: `Logged ${person.displayName}'s run. ${run.added} kcal (65% of the ${run.kcal} burned) is added to the target for ${run.date}.`,
              run: runOut(run),
              target_for_that_day: await targetFor(person.id, run.date),
            };
          }),
      );

      server.registerTool(
        "list_runs",
        {
          title: "Runs",
          description: "A person's runs, newest first, with what each burned and the 65% of that added to its day's target.",
          inputSchema: z.object({ whose, since: z.string().refine(isDate, "YYYY-MM-DD").optional().describe("Only runs on or after this date.") }),
          annotations: { readOnlyHint: true, openWorldHint: false },
        },
        (input) =>
          run(async () => {
            const person = await owner(input.whose);
            return { whose: person.displayName, runs: (await recentRuns(person.id, input.since ?? null, 60)).map(runOut) };
          }),
      );

      server.registerTool(
        "delete_run",
        {
          title: "Remove a run",
          description: "Removes a run by run_id from list_runs or log_run, and takes its calories back off that day's target.",
          inputSchema: z.object({ whose, run_id: z.number().int(), request_id: requestId }),
          annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
        },
        (input) =>
          write("delete_run", input, async () => {
            const person = await owner(input.whose);
            const date = await deleteRun(person, input.run_id);
            if (!date) throw new Error("That run is already gone.");
            return { message: `Removed. The target for ${date} is back to what it was.`, target_for_that_day: await targetFor(person.id, date) };
          }),
      );
    },
    { serverInfo: { name: "tummy", version: "1.0.0" }, instructions: INSTRUCTIONS },
  );
}
