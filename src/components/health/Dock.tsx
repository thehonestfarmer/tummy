"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { WorkoutView } from "@/lib/health/workout";
import { usePoll } from "@/lib/usePoll";
import { formatDay } from "@/lib/health/zone";
import { useHealthDay } from "./HealthDay";
import { ComposerBar } from "./ComposerBar";
import { LogSheet } from "./LogSheet";
import { Sheet } from "./Sheet";
import { StartChooser } from "./Workout";

/**
 * Home's actions, docked at the bottom edge where a thumb reaches (§8): the
 * box food is logged through, with its mic and camera, and a smaller Start
 * workout above it until you've trained today (§7.4). With a session open it is the
 * way back in; after it, a quiet line saying what you did. Beside it,
 * Workouts leads to the routines and the history.
 *
 * On a past day the box logs into that day, and the mic steps aside: a
 * spoken log is about now.
 */
export function Dock() {
  const home = usePathname() === "/today";
  const { day, date } = useHealthDay();
  // The log sheet, and what it was opened with when the mic or the camera on Home started it.
  const [adding, setAdding] = useState<{ audio?: Blob; photo?: File } | null>(null);
  const [starting, setStarting] = useState(false);
  const router = useRouter();
  const { data: workout } = usePoll<WorkoutView | null>("/api/workout", 20_000, null);
  const session = workout?.session;
  const inIt = Boolean(session?.open && !session.finished);
  const workoutButton = "flex h-12 min-w-0 flex-1 items-center justify-center rounded-xl border border-hairline-strong bg-ground-raised text-[1rem] text-ink";

  // Off Home there is nothing to dock, only the phone's own bottom edge to clear.
  if (!home) return <div style={{ height: "var(--safe-bottom)" }} />;

  return (
    <div
      className="border-t border-hairline bg-ground/95 px-4 pt-3 backdrop-blur-sm"
      style={{ paddingBottom: "max(var(--safe-bottom), 0.75rem)" }}
    >
      {date !== null || !workout ? null : (
        <div className="mb-2.5 flex items-center gap-2">
          {inIt ? (
            <Link href="/workout" className={workoutButton}>
              Back to workout{session?.planName ? ` · ${session.planName}` : ""}
            </Link>
          ) : workout.joinable ? (
            <button onClick={() => setStarting(true)} className={workoutButton}>
              Join {workout.joinable.by}&rsquo;s workout
            </button>
          ) : workout.trained ? (
            <Link href="/workout" className="flex h-12 min-w-0 flex-1 items-center justify-center text-[0.9rem] text-ink-dim">
              Trained{session?.planName ? ` · ${session.planName}` : ""}
            </Link>
          ) : (
            <button onClick={() => setStarting(true)} className={workoutButton}>
              Start workout
            </button>
          )}
          {/* Routines, history, and the other person's workout (§8). */}
          <Link href="/workouts" className="flex h-12 shrink-0 items-center rounded-xl border border-hairline px-4 text-[0.95rem] text-ink-dim">
            Workouts
          </Link>
        </div>
      )}
      <ComposerBar
        placeholder={date === null ? "What did you eat?" : `Add to ${formatDay(day.date)}`}
        onOpen={() => setAdding({})}
        onAudio={(audio) => setAdding({ audio })}
        onPhoto={(photo) => setAdding({ photo })}
        voice={date === null}
      />
      {adding ? <LogSheet start={adding.audio || adding.photo ? adding : undefined} onClose={() => setAdding(null)} /> : null}
      {starting && workout ? (
        <Sheet onClose={() => setStarting(false)}>
          <StartChooser view={workout} onStarted={() => router.push("/workout")} />
        </Sheet>
      ) : null}
    </div>
  );
}
