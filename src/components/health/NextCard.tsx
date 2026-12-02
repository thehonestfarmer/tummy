"use client";

import { useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { WorkoutView } from "@/lib/health/workout";
import { usePoll } from "@/lib/usePoll";
import { useHealthDay } from "./HealthDay";
import { Sheet } from "./Sheet";
import { WaistDue, WeighCard } from "./WeighIn";
import { StartChooser } from "./Workout";

/** Until this hour an unweighed morning comes before the workout. */
const MORNING_ENDS = 11;

const never = () => () => {};
/** The hour on this phone, and null on the server, which doesn't know it. */
const useHour = () => useSyncExternalStore(never, () => new Date().getHours(), () => null);

/**
 * The one thing Home puts forward (§8), chosen from what the day still
 * lacks: the workout you are in the middle of, the morning's weigh-in, your
 * partner's workout to join, the next routine, this week's waist. One at a
 * time, except that a workout still to do, or one done, is never hidden by
 * a weigh-in: it sits under it. A past day has no next thing.
 */
export function NextCard() {
  const { day, date } = useHealthDay();
  const router = useRouter();
  const hour = useHour();
  const [starting, setStarting] = useState(false);
  const { data: workout } = usePoll<WorkoutView | null>("/api/workout", 20_000, null);
  if (date !== null || hour === null) return null;

  const session = workout?.session;
  const inIt = Boolean(session?.open && !session.finished);
  const unweighed = day.weight.kg === null;
  // Never a routine kept outside the rotation: those are started from Workouts, by name.
  const next = workout?.choices.find((c) => c.next);

  const card = (label: string, title: string, detail: string | null, action: React.ReactNode) => (
    <section aria-label={label} className="flex items-center gap-3 rounded-2xl border border-hairline-strong bg-ground-raised px-4 py-3.5">
      {/* The words lead to the routines and the history (§8); the button does the thing. */}
      <Link href="/workouts" className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[0.8rem] text-ink-dim">{label}</span>
        <span className="truncate text-[1.05rem] font-semibold">{title}</span>
        {detail ? <span className="truncate text-[0.85rem] text-ink-dim">{detail}</span> : null}
      </Link>
      {action}
    </section>
  );
  const go = "flex h-12 shrink-0 items-center rounded-full bg-ink px-5 text-[1rem] font-bold text-ground";
  const chooser =
    starting && workout ? (
      <Sheet onClose={() => setStarting(false)}>
        <StartChooser view={workout} onStarted={() => router.push("/workout")} />
      </Sheet>
    ) : null;

  if (inIt) {
    return card(
      "Training now",
      session?.planName ?? "Workout",
      null,
      <Link href="/workout" className={go}>
        Back
      </Link>,
    );
  }
  // The workout still to do today: your partner's to join, or the next routine to start.
  const todo = workout?.joinable ? (
    <>
      {card(
        "Next",
        `${workout.joinable.by} is training`,
        workout.joinable.planName,
        <button onClick={() => setStarting(true)} className={go}>
          Join
        </button>,
      )}
      {chooser}
    </>
  ) : workout && !workout.trained ? (
    <>
      {card(
        "Next",
        next?.name ?? "Workout",
        next ? `${next.exercises} exercises · ${next.dated ? "planned for today" : "next in the rotation"}` : "No routine yet",
        <button onClick={() => setStarting(true)} className={go}>
          Start
        </button>,
      )}
      {chooser}
    </>
  ) : null;
  // In the morning the weigh-in comes first, but never in place of the workout: some days start in the gym.
  if (unweighed && hour < MORNING_ENDS && todo) {
    return (
      <div className="flex flex-col gap-2.5">
        <WeighCard />
        {todo}
      </div>
    );
  }
  if (todo) return todo;
  // Once you've trained, the way back to that workout stays on Home, under whatever else is still due.
  const trained = workout?.trained ? (
    <Link href="/workouts" className="flex min-h-[3.25rem] items-center gap-3 rounded-[14px] border border-hairline px-3.5 py-2">
      <span className="min-w-0 flex-1 truncate text-[0.95rem] text-ink-dim">Trained{session?.planName ? ` · ${session.planName}` : ""}</span>
      <span className="shrink-0 text-[0.9rem] text-ink">Look back or add a note</span>
    </Link>
  ) : null;
  const due = unweighed ? <WeighCard /> : day.waist.due ? <WaistDue /> : null;
  if (!due) return trained;
  return (
    <div className="flex flex-col gap-2.5">
      {due}
      {trained}
    </div>
  );
}
