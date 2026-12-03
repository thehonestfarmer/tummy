import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { sql } from "../db";
import { ANCHOR_TZ } from "../config";
import { costMicroUsd, MICROUSD_PER_CREDIT, type Counted } from "./prices";
import { dateIn } from "./zone";

/*
 * The meter (healthspec.md §9.1). Every call to a model goes through
 * `claudeJson`, `geminiJson`, `groqJson` or `transcribe`, and each of those
 * asks `mayCall()` first and tells `recordCall()` what it used afterwards.
 *
 * Who pays is whoever the request belongs to, carried here rather than
 * handed down through every function between a route and a model.
 *
 * A person has a daily allowance of credits, back in full at midnight, and
 * a bank of credits they were granted, spent only once the day's allowance
 * is gone. With both at zero the models are refused until tomorrow;
 * everything that needs no model (picking from the library, typing numbers)
 * carries on. Someone with no allowance set is counted and never refused.
 */

const payer = new AsyncLocalStorage<number>();

/** Runs `fn` with its model calls charged to this person. */
export function chargedTo<T>(userId: number, fn: () => T): T {
  return payer.run(userId, fn);
}

/** What a person is charged for a dollar of what a call cost. */
function markup(): number {
  const m = Number(process.env.CREDIT_MARKUP);
  return Number.isFinite(m) && m > 0 ? m : 1;
}

/** The day a call counts against: the app's anchor zone, so the allowance comes back at one known time. */
const today = () => dateIn(ANCHOR_TZ);

type Standing = {
  /** Credits a day, or null when nothing is held back. */
  daily: number | null;
  /** Charged today, in millionths of a dollar. */
  spentToday: number;
  /** Granted and not yet spent, in millionths of a dollar. May dip below zero by the last call's overrun. */
  bank: number;
};

async function standing(userId: number): Promise<Standing> {
  const [row] = await sql<{ daily: number | null; spent: string; granted: string; drawn: string }[]>`
    select u.daily_credits as daily,
           (select coalesce(sum(charge_microusd), 0) from model_calls where user_id = u.id and local_date = ${today()}) as spent,
           (select coalesce(sum(credits), 0) from credit_grants where user_id = u.id) as granted,
           (select coalesce(sum(from_bank), 0) from model_calls where user_id = u.id) as drawn
    from users u where u.id = ${userId}`;
  if (!row) return { daily: null, spentToday: 0, bank: 0 };
  return { daily: row.daily, spentToday: Number(row.spent), bank: Number(row.granted) * MICROUSD_PER_CREDIT - Number(row.drawn) };
}

/** What is left of today's allowance, in millionths of a dollar. */
const allowanceLeft = (s: Standing) => (s.daily === null ? 0 : Math.max(0, s.daily * MICROUSD_PER_CREDIT - s.spentToday));

export const OUT_OF_CREDIT = "You've used today's credits for reading and voice. They come back at midnight.";

/**
 * Refuses a call for someone with nothing left to spend. A check that can't
 * be made (the database is away) lets the call through: the meter must never
 * be the reason food can't be logged.
 */
export async function mayCall(): Promise<void> {
  const userId = payer.getStore();
  if (userId === undefined) return;
  const s = await standing(userId).catch(() => null);
  if (!s || s.daily === null) return;
  if (allowanceLeft(s) + s.bank <= 0) throw new Error(OUT_OF_CREDIT);
}

export type Provider = "anthropic" | "google" | "groq";

/** Writes down one call. Never throws: a call that worked is not undone by its bookkeeping. */
export async function recordCall(feature: string, provider: Provider, used: Counted): Promise<void> {
  try {
    const userId = payer.getStore() ?? null;
    const cost = costMicroUsd(used);
    if (cost === null) console.warn(`[tummy] no price for ${used.model}; its call is counted with no cost`);
    const charge = Math.ceil((cost ?? 0) * markup());
    const s = userId === null ? null : await standing(userId);
    // Without a daily allowance nothing is rationed, so nothing is drawn from the bank either.
    const fromBank = s && s.daily !== null ? Math.max(0, charge - allowanceLeft(s)) : 0;
    await sql`
      insert into model_calls (user_id, feature, provider, model, input_tokens, cache_read_tokens, cache_write_tokens,
                               output_tokens, audio_seconds, cost_microusd, charge_microusd, from_bank, local_date)
      values (${userId}, ${feature}, ${provider}, ${used.model}, ${used.input ?? 0}, ${used.cacheRead ?? 0},
              ${used.cacheWrite ?? 0}, ${used.output ?? 0}, ${used.audioSeconds ?? null}, ${cost}, ${charge},
              ${fromBank}, ${today()})`;
  } catch (err) {
    console.error("[tummy] a model call wasn't recorded", err);
  }
}

/** Gives someone credits outright. */
export async function grantCredits(userId: number, credits: number, reason: string): Promise<void> {
  await sql`insert into credit_grants (user_id, credits, reason) values (${userId}, ${credits}, ${reason})`;
}

export type UsageView = {
  /** Credits a day, or null when nothing is held back. */
  daily: number | null;
  usedToday: number;
  /** Credits left to spend today, the bank included; null with no allowance set. */
  left: number | null;
  bank: number;
  /** The last 30 days by what the calls were for, dearest first. */
  features: { feature: string; calls: number; credits: number }[];
  /** The last 30 days in dollars of what the providers charged, before any markup. */
  costUsd: number;
};

const credits = (microUsd: number) => Math.round(microUsd / (MICROUSD_PER_CREDIT / 10)) / 10;

export async function usageFor(userId: number): Promise<UsageView> {
  const s = await standing(userId);
  const rows = await sql<{ feature: string; calls: number; charge: string; cost: string }[]>`
    select feature, count(*)::int as calls, coalesce(sum(charge_microusd), 0) as charge, coalesce(sum(cost_microusd), 0) as cost
    from model_calls
    where user_id = ${userId} and local_date > ${today()}::date - 30
    group by feature order by sum(charge_microusd) desc`;
  const bank = Math.max(0, s.bank);
  return {
    daily: s.daily,
    usedToday: credits(s.spentToday),
    left: s.daily === null ? null : credits(allowanceLeft(s) + bank),
    bank: credits(bank),
    features: rows.map((r) => ({ feature: r.feature, calls: r.calls, credits: credits(Number(r.charge)) })),
    costUsd: rows.reduce((n, r) => n + Number(r.cost), 0) / 1_000_000,
  };
}
