"use client";

import { usePathname } from "next/navigation";
import { useHealthDay } from "./HealthDay";
import { MacroDisplay, MacroStrip } from "./MacroBar";
import { WeekStrip } from "./WeekStrip";

/**
 * What stays in view above every screen (§8): the macro display in full on
 * Home, with the week above it when that has been asked for or a past day
 * is on show, and one line everywhere else except workout mode.
 */
export function HealthTop() {
  const path = usePathname();
  const home = path === "/today";
  const { date, week } = useHealthDay();
  // In the gym the food numbers are noise; the workout's own clock takes the top (§7.4).
  if (path === "/workout") return null;
  return (
    <div className="sticky top-0 z-30 bg-ground/95 backdrop-blur-sm">
      {home ? (
        <>
          {week || date !== null ? <WeekStrip /> : null}
          <MacroDisplay />
        </>
      ) : (
        <MacroStrip />
      )}
    </div>
  );
}
