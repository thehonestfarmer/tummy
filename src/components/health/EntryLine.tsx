import type { EntryView } from "@/lib/health/entries";
import { fmt } from "./fields";

/** One thing eaten: when, what, how much of it and what it came to. */
export function EntryLine({ entry, picked }: { entry: EntryView; picked?: boolean }) {
  return (
    <>
      {picked !== undefined ? (
        <span
          aria-hidden
          className="h-4 w-4 shrink-0 rounded-[4px] border"
          style={{ borderColor: "var(--ink-dim)", background: picked ? "var(--ink-dim)" : "transparent" }}
        />
      ) : null}
      <span className="w-11 shrink-0 text-[0.8rem] tabular-nums text-ink-dim">{entry.clock}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[1rem]">{entry.name}</span>
        <span className="block truncate text-[0.8rem] text-ink-dim">
          {entry.count ? `${fmt(entry.count.n)} ${entry.count.n === 1 ? entry.count.label : `${entry.count.label}s`}` : `${fmt(entry.grams, 0)}g`}
          {entry.addedBy ? ` · added by ${entry.addedBy}` : entry.sharedMealId !== null ? " · shared" : ""}
        </span>
      </span>
      <span className="shrink-0 text-[0.9rem] tabular-nums text-ink-dim">{entry.macros.kcal} kcal</span>
    </>
  );
}
