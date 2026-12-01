import "server-only";
import { z } from "zod";
import { sql } from "../db";
import type { User } from "../auth";
import type { Slug } from "../config";
import type { Client } from "./client";
import { fold } from "./fold";
import { countsPerHand, EQUIPMENT, EXERCISE_KINDS, getRoutines, listExercises, plansById, type Equipment, type ExerciseView, type PlanExerciseView, type PlanView } from "./plans";
import { isDate, shiftDate } from "./zone";

/*
 * The session (healthspec.md §7.4) and progression (§7.5). A session belongs
 * to both of us; each follows their own plan in it and sees only their own
 * sets. Whether someone trained today, which exercise is next and what load
 * to try are all worked out from the sets on read.
 */

export type SetView = {
  id: number;
  order: number;
  kind: ExerciseView["kind"];
  warmup: boolean;
  loadKg: number | null;
  perHand: boolean;
  reps: number | null;
  rir: number | null;
  seconds: number | null;
  meters: number | null;
  rounds: number | null;
  rating: number | null;
  at: string;
};

export type Suggestion = {
  loadKg: number | null;
  reps: number | null;
  seconds: number | null;
  meters: number | null;
  rounds: number | null;
  /** Why this load, when there is something to say: "up from 20", or that the dumbbells are full. */
  note: string | null;
};

export type WorkoutExercise = {
  exercise: ExerciseView;
  /** Null for an exercise added to the session, off-plan. */
  block: { index: number; label: string | null; kind: string } | null;
  prescription: string | null;
  targetSets: number | null;
  repMin: number | null;
  repMax: number | null;
  targetRir: number | null;
  stepKg: number;
  /** This session's sets, in order. */
  sets: SetView[];
  /** The working sets of the last session that had this exercise. */
  last: SetView[];
  lastDate: string | null;
  /** What the log button is filled with. */
  suggestion: Suggestion;
  /** Next time's load, when today's sets earned a step up. */
  goesUpTo: number | null;
};

export type SessionView = {
  id: number;
  date: string;
  open: boolean;
  planName: string | null;
  startedAt: string;
  /** Whether you have pressed Finish. */
  finished: boolean;
  rating: number | null;
  note: string | null;
  exercises: WorkoutExercise[];
  lastSetAt: string | null;
};

export type WorkoutView = {
  /** Whose workout this is: the person at the phone, or their partner when one logs for the other. */
  who: { slug: Slug; displayName: string };
  today: string;
  /** The open session you are in, or failing that the one you did today. */
  session: SessionView | null;
  /** Whether you have logged a set today (§7.4): the Start button gives way to "Trained". */
  trained: boolean;
  /** Your partner's open session, when you aren't in it yet. */
  joinable: { by: string; planName: string | null } | null;
  /**
   * What Start workout offers: today's dated plan, else the rotation with the next one first, then the
   * routines kept outside the rotation. The one to put forward is the one marked `next`, when there is one.
   */
  choices: { id: number; name: string; dated: boolean; next: boolean; inRotation: boolean; exercises: number }[];
};

/** A session nobody has touched for this long is over (§7.4). */
const STALE_HOURS = 3;

/** A pair of plate-loaded dumbbells holds at most this much per hand, handle included (§7.5). */
const DUMBBELL_MAX = 20;

type SetRow = {
  id: number;
  session_id: number;
  exercise_id: number;
  set_order: number;
  kind: ExerciseView["kind"];
  warmup: boolean;
  load_kg: number | null;
  per_hand: boolean;
  reps: number | null;
  rir: number | null;
  seconds: number | null;
  meters: number | null;
  rounds: number | null;
  rating: number | null;
  logged_at: Date;
  date: string;
};

const toSet = (r: SetRow): SetView => ({
  id: r.id,
  order: r.set_order,
  kind: r.kind,
  warmup: r.warmup,
  loadKg: r.load_kg,
  perHand: r.per_hand,
  reps: r.reps,
  rir: r.rir,
  seconds: r.seconds,
  meters: r.meters,
  rounds: r.rounds,
  rating: r.rating,
  at: r.logged_at.toISOString(),
});

type Line = {
  targetSets: number | null;
  repMin: number | null;
  repMax: number | null;
  startLoadKg: number | null;
  stepKg: number;
};

/** Whether a session's working sets earned the next step: every planned set at the top of the range (§7.5). */
function earned(sets: SetView[], line: Line): boolean {
  if (line.repMax === null || !sets.length) return false;
  const counted = sets.slice(0, line.targetSets ?? sets.length);
  if (line.targetSets !== null && counted.length < line.targetSets) return false;
  return counted.every((s) => (s.reps ?? 0) >= line.repMax! && (s.loadKg ?? 0) >= (sets[0].loadKg ?? 0));
}

/** The load after `load`, or null when it shouldn't climb: nothing added to a bodyweight exercise, or full dumbbells. */
function stepUp(load: number, exercise: ExerciseView, line: Line): number | null {
  if (exercise.equipment === "bodyweight" && load === 0) return null;
  const next = Math.round((load + line.stepKg) * 100) / 100;
  return exercise.equipment === "dumbbell" && next > DUMBBELL_MAX ? null : next;
}

const blank: Suggestion = { loadKg: null, reps: null, seconds: null, meters: null, rounds: null, note: null };

/**
 * What to try next (§7.5): the set just done, repeated; or last session's
 * load, one step heavier if it was earned; or the plan's start load. It only
 * ever climbs, and whatever is logged instead is what tomorrow follows from.
 */
function suggest(exercise: ExerciseView, line: Line, today: SetView[], last: SetView[]): Suggestion {
  const working = today.filter((s) => !s.warmup);
  const prev = working[working.length - 1] ?? today[today.length - 1];
  if (prev) return { ...blank, loadKg: prev.loadKg, reps: prev.reps, seconds: prev.seconds, meters: prev.meters, rounds: prev.rounds };

  if (exercise.kind !== "load_reps") {
    const was = last[0];
    return was ? { ...blank, loadKg: was.loadKg, seconds: was.seconds, meters: was.meters, rounds: was.rounds } : blank;
  }
  if (!last.length) {
    const empty = exercise.equipment === "barbell" ? 20 : exercise.equipment === "dumbbell" ? 2.5 : 0;
    return { ...blank, loadKg: line.startLoadKg ?? empty, reps: line.repMin ?? line.repMax ?? 8 };
  }
  const load = last[0].loadKg ?? 0;
  if (earned(last, line)) {
    const next = stepUp(load, exercise, line);
    if (next !== null) return { ...blank, loadKg: next, reps: line.repMin ?? last[0].reps, note: `up from ${load}` };
    if (exercise.equipment === "dumbbell") return { ...blank, loadKg: load, reps: last[0].reps, note: "the dumbbells are full: go for more reps" };
  }
  return { ...blank, loadKg: load, reps: last[0].reps };
}

/** Closes a session nobody has touched for three hours, so a forgotten Finish never blocks tomorrow. */
async function closeStale(): Promise<void> {
  await sql`
    update sessions s set ended_at = now()
    where s.ended_at is null
      and greatest(s.started_at, coalesce((select max(logged_at) from sets where session_id = s.id), s.started_at),
                   coalesce((select max(joined_at) from session_people where session_id = s.id), s.started_at))
          < now() - make_interval(hours => ${STALE_HOURS})`;
}

type SessionRow = { id: number; date: string; started_at: Date; ended_at: Date | null; started_by_name: string | null };
type PersonRow = { session_id: number; user_id: number; plan_id: number | null; finished_at: Date | null; rating: number | null; note: string | null };

/**
 * Everything the workout screen and the Start button need for one person.
 * `extra` names exercises the person has added on their screen but not yet
 * done a set of: they exist nowhere else until then (§7.4).
 */
export async function getWorkout(me: User, today: string, extra: number[] = []): Promise<WorkoutView> {
  await closeStale();
  const [sessions, routines] = await Promise.all([
    sql<SessionRow[]>`
      select s.id, to_char(s.date, 'YYYY-MM-DD') as date, s.started_at, s.ended_at, u.display_name as started_by_name
      from sessions s left join users u on u.id = s.started_by
      where s.ended_at is null or s.date = ${today}
      order by (s.ended_at is null) desc, s.started_at desc`,
    getRoutines(me, today),
  ]);
  const people = sessions.length
    ? await sql<PersonRow[]>`select session_id, user_id, plan_id, finished_at, rating, note from session_people where session_id = any(${sessions.map((s) => s.id)})`
    : [];
  const mine = (s: SessionRow) => people.find((p) => p.session_id === s.id && p.user_id === me.id);
  const open = sessions.find((s) => s.ended_at === null);
  const shown = (open && mine(open) ? open : undefined) ?? sessions.find((s) => s.ended_at !== null && mine(s));

  let joinable: WorkoutView["joinable"] = null;
  if (open && !mine(open)) {
    const starter = people.find((p) => p.session_id === open.id);
    const [plan] = starter?.plan_id ? await plansById([starter.plan_id]) : [];
    joinable = { by: open.started_by_name ?? "Your partner", planName: plan?.name ?? null };
  }

  const [{ trained }] = await sql<{ trained: boolean }[]>`
    select exists (
      select 1 from sets t join sessions s on s.id = t.session_id where t.user_id = ${me.id} and s.date = ${today}
    ) as trained`;

  const offered = routines.dated ? [routines.dated, ...routines.routines] : routines.routines;
  const choices = offered
    .map((p) => ({
      id: p.id,
      name: p.name,
      dated: p.date !== null,
      next: routines.dated ? p.date !== null : p.name === routines.next,
      inRotation: p.inRotation,
      exercises: p.blocks.reduce((n, b) => n + b.exercises.length, 0),
    }))
    .sort((a, b) => Number(b.next) - Number(a.next));

  const who = { slug: me.slug, displayName: me.displayName };
  if (!shown) return { who, today, session: null, trained, joinable, choices };

  const person = mine(shown)!;
  const [plan] = person.plan_id ? await plansById([person.plan_id]) : [];
  const session = await sessionView(me, shown, person, plan ?? null, shown.ended_at === null ? extra : []);
  return { who, today, session, trained, joinable, choices };
}

async function sessionView(me: User, s: SessionRow, person: PersonRow, plan: PlanView | null, extra: number[]): Promise<SessionView> {
  const todays = await sql<SetRow[]>`
    select t.*, to_char(s.date, 'YYYY-MM-DD') as date from sets t join sessions s on s.id = t.session_id
    where t.session_id = ${s.id} and t.user_id = ${me.id} order by t.set_order, t.id`;

  const planned = (plan?.blocks ?? []).flatMap((b, index) => b.exercises.map((e) => ({ ...e, block: { index, label: b.label, kind: b.kind } })));
  const plannedIds = new Set(planned.map((p) => p.exercise.id));
  // Off-plan exercises in the order they were first done, then any just added and not yet done.
  const addedIds = [...new Set([...todays.map((t) => t.exercise_id), ...extra])].filter((id) => !plannedIds.has(id));
  const added = addedIds.length ? (await listExercises()).filter((e) => addedIds.includes(e.id)) : [];
  const ids = [...plannedIds, ...addedIds];

  // The last session before this one that had each exercise: its working sets.
  const history = ids.length
    ? await sql<SetRow[]>`
        select t.*, to_char(s.date, 'YYYY-MM-DD') as date from sets t join sessions s on s.id = t.session_id
        where t.user_id = ${me.id} and t.exercise_id = any(${ids}) and t.session_id <> ${s.id} and not t.warmup
          and t.session_id = (
            select t2.session_id from sets t2
            where t2.user_id = ${me.id} and t2.exercise_id = t.exercise_id and t2.session_id <> ${s.id} and not t2.warmup
              and t2.logged_at < ${s.started_at}
            order by t2.logged_at desc limit 1)
        order by t.set_order, t.id`
    : [];

  const build = (exercise: ExerciseView, line: Line, rest: Pick<WorkoutExercise, "block" | "prescription" | "targetRir">): WorkoutExercise => {
    const sets = todays.filter((t) => t.exercise_id === exercise.id).map(toSet);
    const lastRows = history.filter((h) => h.exercise_id === exercise.id);
    const last = lastRows.map(toSet);
    const working = sets.filter((x) => !x.warmup);
    const up = exercise.kind === "load_reps" && earned(working, line) ? stepUp(working[0].loadKg ?? 0, exercise, line) : null;
    return {
      exercise,
      ...rest,
      targetSets: line.targetSets,
      repMin: line.repMin,
      repMax: line.repMax,
      stepKg: line.stepKg,
      sets,
      last,
      lastDate: lastRows[0]?.date ?? null,
      suggestion: suggest(exercise, line, sets, last),
      goesUpTo: up,
    };
  };

  const exercises = [
    ...planned.map((p) => build(p.exercise, p, { block: p.block, prescription: p.prescription, targetRir: p.targetRir })),
    ...addedIds.flatMap((id) => {
      const exercise = added.find((e) => e.id === id);
      const stepKg = exercise?.equipment === "bodyweight" ? 1.25 : 2.5;
      return exercise
        ? [build(exercise, { targetSets: null, repMin: null, repMax: null, startLoadKg: null, stepKg }, { block: null, prescription: null, targetRir: null })]
        : [];
    }),
  ];

  const lastSet = todays.reduce<Date | null>((m, t) => (!m || t.logged_at > m ? t.logged_at : m), null);
  return {
    id: s.id,
    date: s.date,
    open: s.ended_at === null,
    planName: plan?.name ?? null,
    startedAt: s.started_at.toISOString(),
    finished: person.finished_at !== null,
    rating: person.rating,
    note: person.note,
    exercises,
    lastSetAt: lastSet?.toISOString() ?? null,
  };
}

/**
 * Starts a workout, or joins the one your partner has open: there is only
 * ever one session at a time (§7.4). `planId` is one of your own plans, or
 * null for a session with no plan.
 */
export async function startWorkout(me: User, today: string, planId: number | null): Promise<void> {
  await closeStale();
  if (planId !== null) {
    const [plan] = await sql`select 1 from plans where id = ${planId} and user_id = ${me.id} and archived_at is null`;
    if (!plan) throw new Error("That plan isn't one of yours any more.");
  }
  await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('tummy:session'))`;
    let [open] = await tx<{ id: number }[]>`select id from sessions where ended_at is null`;
    if (!open) [open] = await tx<{ id: number }[]>`insert into sessions (date, started_by) values (${today}, ${me.id}) returning id`;
    await tx`
      insert into session_people (session_id, user_id, plan_id) values (${open.id}, ${me.id}, ${planId})
      on conflict (session_id, user_id) do update set finished_at = null, plan_id = coalesce(session_people.plan_id, excluded.plan_id)`;
  });
}

async function openSession(me: User): Promise<number> {
  const [row] = await sql<{ id: number }[]>`
    select s.id from sessions s join session_people p on p.session_id = s.id and p.user_id = ${me.id} where s.ended_at is null`;
  if (!row) throw new Error("There's no workout open. Start one first.");
  return row.id;
}

const amount = (max: number) => z.number().min(0).max(max).nullable().optional();

export const SetInput = z.object({
  exerciseId: z.number().int(),
  warmup: z.boolean().optional(),
  loadKg: amount(1000),
  reps: z.number().int().min(0).max(1000).nullable().optional(),
  rir: amount(20),
  seconds: amount(36_000),
  meters: amount(100_000),
  rounds: amount(1000),
  rating: z.number().int().min(0).max(10).nullable().optional(),
});

export type SetInput = z.infer<typeof SetInput>;

/** A set as sent, checked against its exercise: a set must carry the number its kind is measured in. */
async function readSet(raw: unknown) {
  const parsed = SetInput.safeParse(raw);
  if (!parsed.success) throw new Error("That set doesn't look right.");
  const p = parsed.data;
  const [exercise] = await sql<{ id: number; kind: ExerciseView["kind"]; equipment: Equipment; per_hand: boolean | null }[]>`
    select id, kind, equipment, per_hand from exercises where id = ${p.exerciseId}`;
  if (!exercise) throw new Error("That exercise isn't in the list.");
  const needs = { load_reps: p.reps, time: p.seconds, distance: p.meters, rounds: p.rounds }[exercise.kind];
  if (needs === null || needs === undefined) throw new Error("That set is missing its number.");
  return { p, exercise };
}

/** Throws what `logSet` would, without logging: for checking a whole list before any of it is written. */
export async function checkSet(raw: unknown): Promise<void> {
  await readSet(raw);
}

/**
 * Logs one set into `me`'s open session, which a partner may do on their
 * behalf. Its kind and how its load is counted come from the exercise.
 *
 * With `pastSessionId` (from `pastSession`) the set goes into that finished
 * session instead, and the session stays finished. Its time is two minutes
 * after that person's last set there, so sets entered afterwards keep the
 * order they were given in and belong to the session's day, not to the
 * moment they were typed.
 */
export async function logSet(
  me: User,
  raw: unknown,
  ctx: { source: "touch" | "voice" | "mcp"; client?: Client; inputText?: string; /** Who typed it, when that isn't `me`. */ enteredBy?: User; pastSessionId?: number },
): Promise<number> {
  const { p, exercise } = await readSet(raw);
  const past = ctx.pastSessionId ?? null;
  const sessionId = past ?? (await openSession(me));
  const perHand = countsPerHand(exercise.equipment, exercise.per_hand);
  const at =
    past === null
      ? sql`now()`
      : sql`(select least(now(), greatest(s.started_at, coalesce((select max(logged_at) from sets where session_id = s.id and user_id = ${me.id}), s.started_at))
                                 + interval '2 minutes')
             from sessions s where s.id = ${past})`;
  const [{ id }] = await sql<{ id: number }[]>`
    insert into sets (session_id, user_id, exercise_id, set_order, kind, warmup, load_kg, per_hand, reps, rir, seconds, meters, rounds, rating,
                      source, client, input_text, entered_by, logged_at)
    values (${sessionId}, ${me.id}, ${exercise.id},
            (select coalesce(max(set_order), 0) + 1 from sets where session_id = ${sessionId} and user_id = ${me.id}),
            ${exercise.kind}, ${p.warmup ?? false}, ${p.loadKg ?? null}, ${perHand}, ${p.reps ?? null}, ${p.rir ?? null},
            ${p.seconds ?? null}, ${p.meters ?? null}, ${p.rounds ?? null}, ${p.rating ?? null},
            ${ctx.source}, ${ctx.client ?? "pwa"}, ${ctx.inputText ?? null}, ${(ctx.enteredBy ?? me).id}, ${at})
    returning id`;
  if (past === null) {
    // Logging again after Finish means it wasn't finished.
    await sql`update session_people set finished_at = null where session_id = ${sessionId} and user_id = ${me.id}`;
  } else {
    // A finished session ends with its last set, whoever's it was.
    await sql`update sessions set ended_at = greatest(ended_at, (select logged_at from sets where id = ${id})) where id = ${past} and ended_at is not null`;
    await sql`
      update session_people set finished_at = greatest(finished_at, (select logged_at from sets where id = ${id}))
      where session_id = ${past} and user_id = ${me.id}`;
  }
  return id;
}

/** How far back a workout can be entered after the fact. */
export const BACKDATE_DAYS = 14;

/** The time of day a workout entered afterwards is given, on its own date: nobody said when it was. */
const PAST_HOUR = "12:00";

/** Where sets entered after the fact go: a finished session by id, or a new one on a past date. */
export type PastTarget = { sessionId: number } | { date: string; planId: number | null };

/**
 * The finished session that a workout entered after the fact goes into,
 * made if need be (§7.4). Returns its id, for `logSet`.
 *
 * A new one is born finished, at midday on its own date in `tz`, so it is
 * never the open session: Home never shows it as in progress, the partner is
 * never asked to join it, and the session open today is not touched. Its
 * times are on its date, so history, progression and the rotation, which all
 * go by when a session was, put it where it belongs.
 *
 * A date takes one session per person here. A second call for the same date
 * is refused with that session's id, and sending the id is how more is added
 * to it: a retry or a second telling of the same workout must not become two.
 */
export async function pastSession(me: User, today: string, tz: string, target: PastTarget): Promise<number> {
  const inWindow = (date: string) => {
    if (date > today) throw new Error(`${date} hasn't happened yet (today is ${today}). A workout can't be logged ahead of time.`);
    if (date < shiftDate(today, -BACKDATE_DAYS)) {
      throw new Error(`${date} is more than ${BACKDATE_DAYS} days back (today is ${today}). A workout can only be entered up to ${BACKDATE_DAYS} days late.`);
    }
  };
  return sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('tummy:session'))`;

    if ("sessionId" in target) {
      const [s] = await tx<{ id: number; date: string; open: boolean }[]>`
        select id, to_char(date, 'YYYY-MM-DD') as date, ended_at is null as open from sessions where id = ${target.sessionId}`;
      if (!s) throw new Error(`There is no session ${target.sessionId}.`);
      if (s.open) throw new Error("That session is still open: log into it without session_id or date.");
      inWindow(s.date);
      // Someone who wasn't in it joins it as of when it was, already finished.
      await tx`
        insert into session_people (session_id, user_id, joined_at, finished_at)
        select id, ${me.id}, started_at, ended_at from sessions where id = ${s.id}
        on conflict (session_id, user_id) do nothing`;
      return s.id;
    }

    const { date, planId } = target;
    if (!isDate(date)) throw new Error("A date is written YYYY-MM-DD.");
    inWindow(date);
    if (date === today) throw new Error("Today's workout is started and logged as usual, with no date.");
    if (planId !== null) {
      const [plan] = await tx`select 1 from plans where id = ${planId} and user_id = ${me.id} and archived_at is null`;
      if (!plan) throw new Error("That plan isn't one of theirs any more.");
    }
    const there = await tx<{ id: number; plan: string | null; sets: number }[]>`
      select s.id, p.name as plan, (select count(*)::int from sets t where t.session_id = s.id and t.user_id = sp.user_id) as sets
      from sessions s join session_people sp on sp.session_id = s.id and sp.user_id = ${me.id} left join plans p on p.id = sp.plan_id
      where s.date = ${date} order by s.started_at`;
    if (there.length) {
      const list = there.map((x) => `session_id ${x.id} (${x.plan ?? "no plan"}, ${x.sets} set${x.sets === 1 ? "" : "s"})`).join("; ");
      throw new Error(
        `${me.displayName} already has a workout on ${date}: ${list}. Nothing was written. To add to it, call log_sets with session_id: ${there[0].id} ` +
          `in place of date. If the person is telling you about that same workout again, it is already logged.`,
      );
    }
    const [{ id }] = await tx<{ id: number }[]>`
      insert into sessions (date, started_by, started_at, ended_at)
      select ${date}::date, ${me.id}, t.at, t.at from (select (${date}::date + ${PAST_HOUR}::time) at time zone ${tz} as at) t
      returning id`;
    await tx`
      insert into session_people (session_id, user_id, plan_id, joined_at, finished_at)
      select id, ${me.id}, ${planId}, started_at, ended_at from sessions where id = ${id}`;
    return id;
  }) as Promise<number>;
}

export type MovedSets = {
  to: ExerciseView;
  moved: { id: number; date: string; from: string }[];
  /** How many now have their load counted per hand where it wasn't, or the other way round. */
  reread: number;
};

/**
 * Re-points sets of `me`'s at another exercise: the set was logged under the
 * wrong name. Its session, order, time and numbers stay as they are, which a
 * new log and a delete would lose. It takes the new exercise's kind and its
 * way of counting the load, like any set logged there. All or nothing.
 */
export async function moveSets(me: User, setIds: number[], exerciseId: number): Promise<MovedSets> {
  const ids = [...new Set(setIds)];
  const to = (await listExercises()).find((e) => e.id === exerciseId);
  if (!to) throw new Error("That exercise isn't in the list.");
  return sql.begin(async (tx) => {
    const rows = await tx<(SetRow & { from: string })[]>`
      select t.*, to_char(s.date, 'YYYY-MM-DD') as date, x.name as from
      from sets t join sessions s on s.id = t.session_id join exercises x on x.id = t.exercise_id
      where t.id = any(${ids}) and t.user_id = ${me.id} order by t.logged_at, t.id for update of t`;
    const missing = ids.filter((id) => !rows.some((r) => r.id === id));
    if (missing.length) throw new Error(`${missing.map((id) => `Set ${id}`).join(", ")} ${missing.length === 1 ? "isn't a set" : "aren't sets"} of ${me.displayName}'s. Nothing was moved.`);
    const same = rows.filter((r) => r.exercise_id === to.id);
    if (same.length) throw new Error(`${same.map((r) => `Set ${r.id}`).join(", ")} ${same.length === 1 ? "is" : "are"} already ${to.name}. Nothing was moved.`);
    const field = ({ load_reps: "reps", time: "seconds", distance: "meters", rounds: "rounds" } as const)[to.kind];
    const short = rows.filter((r) => r[field] === null);
    if (short.length) {
      throw new Error(`${to.name} is measured in ${field}, and ${short.map((r) => `set ${r.id}`).join(", ")} ${short.length === 1 ? "has" : "have"} none. Nothing was moved.`);
    }
    await tx`update sets set exercise_id = ${to.id}, kind = ${to.kind}, per_hand = ${to.perHand} where id = any(${ids}) and user_id = ${me.id}`;
    return {
      to,
      moved: rows.map((r) => ({ id: r.id, date: r.date, from: r.from })),
      reread: rows.filter((r) => r.load_kg !== null && r.per_hand !== to.perHand).length,
    };
  }) as Promise<MovedSets>;
}

const SetPatch = SetInput.omit({ exerciseId: true }).partial();

/** Corrects one of your own sets: any of its numbers, its reps in reserve, or whether it was a warm-up. */
export async function updateSet(me: User, id: number, raw: unknown): Promise<void> {
  const parsed = SetPatch.safeParse(raw);
  if (!parsed.success) throw new Error("That set doesn't look right.");
  const p = parsed.data;
  const has = (k: keyof typeof p) => p[k] !== undefined;
  const rows = await sql`
    update sets set
      warmup  = case when ${has("warmup")} then ${p.warmup ?? false} else warmup end,
      load_kg = case when ${has("loadKg")} then ${p.loadKg ?? null} else load_kg end,
      reps    = case when ${has("reps")} then ${p.reps ?? null} else reps end,
      rir     = case when ${has("rir")} then ${p.rir ?? null} else rir end,
      seconds = case when ${has("seconds")} then ${p.seconds ?? null} else seconds end,
      meters  = case when ${has("meters")} then ${p.meters ?? null} else meters end,
      rounds  = case when ${has("rounds")} then ${p.rounds ?? null} else rounds end,
      rating  = case when ${has("rating")} then ${p.rating ?? null} else rating end
    where id = ${id} and user_id = ${me.id} returning id`;
  if (!rows.length) throw new Error("That set is gone.");
}

export async function deleteSet(me: User, id: number): Promise<void> {
  await sql`delete from sets where id = ${id} and user_id = ${me.id}`;
}

/**
 * Your Finish (§7.4): a rating and a note, and the session closes once
 * everyone in it has finished. A session nobody logged a set in was a
 * mis-tap, and leaves nothing behind.
 */
export async function finishWorkout(me: User, raw: unknown): Promise<void> {
  const parsed = z.object({ rating: z.number().int().min(0).max(10).nullable().optional(), note: z.string().trim().max(1000).nullable().optional() }).safeParse(raw);
  if (!parsed.success) throw new Error("A rating is a number from 0 to 10.");
  const sessionId = await openSession(me);
  await sql.begin(async (tx) => {
    await tx`
      update session_people set finished_at = now(), rating = ${parsed.data.rating ?? null}, note = ${parsed.data.note || null}
      where session_id = ${sessionId} and user_id = ${me.id}`;
    const [{ waiting }] = await tx<{ waiting: number }[]>`
      select count(*)::int as waiting from session_people where session_id = ${sessionId} and finished_at is null`;
    if (waiting) return;
    const [{ sets }] = await tx<{ sets: number }[]>`select count(*)::int as sets from sets where session_id = ${sessionId}`;
    if (sets) await tx`update sessions set ended_at = now() where id = ${sessionId}`;
    else await tx`delete from sessions where id = ${sessionId}`;
  });
}

/**
 * Your rating and note on a session you were in, written or rewritten at any
 * time afterwards (§7.4): what you think of a workout often comes later.
 */
export async function noteSession(me: User, sessionId: number, raw: unknown): Promise<void> {
  const parsed = z.object({ rating: z.number().int().min(0).max(10).nullable(), note: z.string().trim().max(1000).nullable() }).safeParse(raw);
  if (!parsed.success) throw new Error("A rating is a number from 0 to 10, and a note is up to 1,000 characters.");
  const rows = await sql`
    update session_people set rating = ${parsed.data.rating}, note = ${parsed.data.note || null}
    where session_id = ${sessionId} and user_id = ${me.id} returning session_id`;
  if (!rows.length) throw new Error("That workout isn't in the history any more.");
}

const NewExercise = z.object({
  name: z.string().trim().min(1).max(120),
  kind: z.enum(EXERCISE_KINDS).default("load_reps"),
  equipment: z.enum(EQUIPMENT).default("other"),
});

/** An exercise made in the gym, for one that isn't in the list (§7.2). A name we already use, in any spelling, is that exercise. */
export async function createExercise(me: User, raw: unknown): Promise<ExerciseView> {
  const parsed = NewExercise.safeParse(raw);
  if (!parsed.success) throw new Error("An exercise needs a name.");
  const p = parsed.data;
  const all = await listExercises();
  const same = all.find((e) => [e.name, ...e.aliases].some((s) => fold(s) === fold(p.name)));
  if (same) return same;
  const [{ id }] = await sql<{ id: number }[]>`
    insert into exercises (name, kind, equipment, created_by) values (${p.name}, ${p.kind}, ${p.equipment}, ${me.id}) returning id`;
  return { id, name: p.name, aliases: [], kind: p.kind, equipment: p.equipment, perHand: countsPerHand(p.equipment, null) };
}

/** Every set of one exercise for one person, newest session first, for reading progress over time. */
export async function exerciseHistory(owner: User, exerciseId: number, sinceDate: string | null) {
  const rows = await sql<SetRow[]>`
    select t.*, to_char(s.date, 'YYYY-MM-DD') as date from sets t join sessions s on s.id = t.session_id
    where t.user_id = ${owner.id} and t.exercise_id = ${exerciseId} and (${sinceDate}::date is null or s.date >= ${sinceDate}::date)
    order by s.date desc, t.set_order, t.id`;
  const days: { date: string; sets: SetView[] }[] = [];
  for (const r of rows) {
    if (days[days.length - 1]?.date !== r.date) days.push({ date: r.date, sets: [] });
    days[days.length - 1].sets.push(toSet(r));
  }
  return days;
}

/** One line of a routine as it stands today: what the plan asks, the load to try, and what was done last. */
export type RoutineLine = PlanExerciseView & { suggestion: Suggestion; last: SetView[]; lastDate: string | null };

export type RoutineCard = {
  id: number;
  name: string;
  notes: string | null;
  /** Set on the dated plan for today. */
  date: string | null;
  /** What the rotation, or today's dated plan, says to do now. */
  next: boolean;
  /** False for a routine kept outside the rotation. */
  inRotation: boolean;
  /** The last day it was trained. */
  lastDone: string | null;
  blocks: { label: string | null; kind: string; exercises: RoutineLine[] }[];
};

export type PastSession = {
  id: number;
  date: string;
  open: boolean;
  planName: string | null;
  rating: number | null;
  note: string | null;
  exercises: { exercise: ExerciseView; sets: SetView[] }[];
};

export type WorkoutsView = {
  workout: WorkoutView;
  routines: RoutineCard[];
  /** Sessions with at least one set, newest first. */
  history: PastSession[];
};

const HISTORY_SESSIONS = 40;

/**
 * The Workouts screen for one person (§8): where they are today, their
 * routines with the load each exercise would start at, and what they have
 * done. All of it read from the plans and the sets; nothing here is stored.
 */
export async function getWorkouts(me: User, today: string): Promise<WorkoutsView> {
  const [workout, routines, exercises] = await Promise.all([getWorkout(me, today), getRoutines(me, today), listExercises()]);
  const plans = routines.dated ? [routines.dated, ...routines.routines] : routines.routines;
  const ids = [...new Set(plans.flatMap((p) => p.blocks.flatMap((b) => b.exercises.map((e) => e.exercise.id))))];

  const [lastSets, lastDone, sessions] = await Promise.all([
    // The working sets of the latest session that had each exercise.
    ids.length
      ? sql<SetRow[]>`
          select t.*, to_char(s.date, 'YYYY-MM-DD') as date from sets t join sessions s on s.id = t.session_id
          where t.user_id = ${me.id} and t.exercise_id = any(${ids}) and not t.warmup
            and t.session_id = (
              select t2.session_id from sets t2
              where t2.user_id = ${me.id} and t2.exercise_id = t.exercise_id and not t2.warmup
              order by t2.logged_at desc limit 1)
          order by t.set_order, t.id`
      : Promise.resolve([] as SetRow[]),
    plans.length
      ? sql<{ plan_id: number; date: string }[]>`
          select sp.plan_id, to_char(max(s.date), 'YYYY-MM-DD') as date
          from session_people sp join sessions s on s.id = sp.session_id
          where sp.user_id = ${me.id} and sp.plan_id = any(${plans.map((p) => p.id)})
            and exists (select 1 from sets t where t.session_id = sp.session_id and t.user_id = sp.user_id)
          group by sp.plan_id`
      : Promise.resolve([] as { plan_id: number; date: string }[]),
    sql<PastRow[]>`
      select s.id, to_char(s.date, 'YYYY-MM-DD') as date, s.ended_at, p.name as plan_name, sp.rating, sp.note
      from session_people sp join sessions s on s.id = sp.session_id left join plans p on p.id = sp.plan_id
      where sp.user_id = ${me.id}
        and exists (select 1 from sets t where t.session_id = sp.session_id and t.user_id = sp.user_id)
      order by s.date desc, s.started_at desc limit ${HISTORY_SESSIONS}`,
  ]);

  const cards: RoutineCard[] = plans.map((p) => ({
    id: p.id,
    name: p.name,
    notes: p.notes,
    date: p.date,
    next: routines.dated ? p.date !== null : p.name === routines.next,
    inRotation: p.inRotation,
    lastDone: lastDone.find((d) => d.plan_id === p.id)?.date ?? null,
    blocks: p.blocks.map((b) => ({
      label: b.label,
      kind: b.kind,
      exercises: b.exercises.map((e) => {
        const rows = lastSets.filter((r) => r.exercise_id === e.exercise.id);
        const last = rows.map(toSet);
        return { ...e, suggestion: suggest(e.exercise, e, [], last), last, lastDate: rows[0]?.date ?? null };
      }),
    })),
  }));

  return { workout, routines: cards, history: await pastSessions(me, sessions, exercises) };
}

type PastRow = { id: number; date: string; ended_at: Date | null; plan_name: string | null; rating: number | null; note: string | null };

/** Sessions as history shows them: one person's sets, by exercise in the order each was first done. */
async function pastSessions(me: User, sessions: PastRow[], exercises: ExerciseView[]): Promise<PastSession[]> {
  const sets = sessions.length
    ? await sql<SetRow[]>`
        select t.*, to_char(s.date, 'YYYY-MM-DD') as date from sets t join sessions s on s.id = t.session_id
        where t.user_id = ${me.id} and t.session_id = any(${sessions.map((x) => x.id)}) order by t.set_order, t.id`
    : [];
  const byId = new Map(exercises.map((e) => [e.id, e]));
  return sessions.map((x) => {
    const mine = sets.filter((t) => t.session_id === x.id);
    const order = [...new Set(mine.map((t) => t.exercise_id))];
    return {
      id: x.id,
      date: x.date,
      open: x.ended_at === null,
      planName: x.plan_name,
      rating: x.rating,
      note: x.note,
      exercises: order.flatMap((id) => {
        const exercise = byId.get(id);
        return exercise ? [{ exercise, sets: mine.filter((t) => t.exercise_id === id).map(toSet) }] : [];
      }),
    };
  });
}

/** One session of `me`'s as history shows it, sets or none: what a workout entered after the fact is answered with. */
export async function getSession(me: User, id: number): Promise<PastSession | null> {
  const rows = await sql<PastRow[]>`
    select s.id, to_char(s.date, 'YYYY-MM-DD') as date, s.ended_at, p.name as plan_name, sp.rating, sp.note
    from session_people sp join sessions s on s.id = sp.session_id left join plans p on p.id = sp.plan_id
    where sp.user_id = ${me.id} and s.id = ${id}`;
  return (await pastSessions(me, rows, await listExercises()))[0] ?? null;
}
