"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { FridgeView } from "@/lib/health/fridge";
import { formatDay } from "@/lib/health/zone";
import { useHealthDay } from "./HealthDay";
import { ComposerBar } from "./ComposerBar";
import { LogSheet } from "./LogSheet";
import { BodySheet, bodyLine } from "./WeighIn";

/**
 * Home's actions, docked at the bottom edge where a thumb reaches (§8): the
 * box food is logged through, with its mic and camera, and above it the two
 * places that aren't today's food: the fridge, and Body (weight, waist,
 * runs).
 *
 * On a past day the box logs into that day, and the mic steps aside: a
 * spoken log is about now.
 */
export function Dock() {
  const home = usePathname() === "/today";
  const { day, date } = useHealthDay();
  // The log sheet, and what it was opened with when the mic or the camera on Home started it.
  const [adding, setAdding] = useState<{ audio?: Blob; photo?: File } | null>(null);
  const [body, setBody] = useState(false);
  const [stocked, setStocked] = useState<number | null>(null);
  const eaten = day.me.totals.kcal + day.partner.totals.kcal;

  // How many foods are in the house, read again whenever either of you eats.
  useEffect(() => {
    if (!home) return;
    let live = true;
    fetch("/api/fridge", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((json: FridgeView) => live && setStocked(json.items.length))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [home, eaten]);

  // Off Home there is nothing to dock, only the phone's own bottom edge to clear.
  if (!home) return <div style={{ height: "var(--safe-bottom)" }} />;

  const place = "flex min-h-[3.5rem] min-w-0 flex-col justify-center gap-0.5 rounded-[14px] border border-hairline px-3.5 py-2 text-left";
  return (
    <div
      className="border-t border-hairline bg-ground/95 px-4 pt-3 backdrop-blur-sm"
      style={{ paddingBottom: "max(var(--safe-bottom), 0.75rem)" }}
    >
      <div className="mb-2.5 grid grid-cols-2 gap-2.5">
        <Link href="/library" className={place}>
          <span className="text-[1rem] font-semibold">Fridge</span>
          <span className="truncate text-[0.8rem] text-ink-dim">
            {stocked === null ? " " : stocked ? `${stocked} ${stocked === 1 ? "food" : "foods"} in` : "Empty"}
          </span>
        </Link>
        <button onClick={() => setBody(true)} className={place}>
          <span className="text-[1rem] font-semibold">Body</span>
          <span className="truncate text-[0.8rem] tabular-nums text-ink-dim">{bodyLine(day, date !== null)}</span>
        </button>
      </div>
      <ComposerBar
        placeholder={date === null ? "What did you eat?" : `Add to ${formatDay(day.date)}`}
        onOpen={() => setAdding({})}
        onAudio={(audio) => setAdding({ audio })}
        onPhoto={(photo) => setAdding({ photo })}
        voice={date === null}
      />
      {adding ? <LogSheet start={adding.audio || adding.photo ? adding : undefined} onClose={() => setAdding(null)} /> : null}
      {body ? <BodySheet onClose={() => setBody(false)} /> : null}
    </div>
  );
}
