import type { UsageView } from "@/lib/health/usage";

/** What each kind of call is for, in the words the app uses for it. */
const NAMES: Record<string, string> = {
  label_read: "Reading labels",
  name_read: "Adding a food by name",
  reference_match: "Matching to the food table",
  shopping_photo: "Reading shopping photos",
  run_screenshot: "Reading run screenshots",
  food_log: "Understanding what you said or typed",
  food_choice: "Choosing between similar foods",
  voice: "Listening",
};

const n = (credits: number) => (Number.isInteger(credits) ? String(credits) : credits.toFixed(1));

/**
 * What the models have cost you (healthspec.md §9.1): today against your
 * allowance, and the last 30 days by what the calls were for. A credit is a
 * tenth of a cent.
 */
export function UsageSettings({ usage }: { usage: UsageView }) {
  return (
    <section className="pt-6">
      <h2 className="text-[0.8rem] text-ink-faint">Credits</h2>
      <p className="pt-1.5 text-ink-dim">
        {usage.daily === null
          ? `${n(usage.usedToday)} used today. Nothing is held back.`
          : `${n(usage.usedToday)} of ${usage.daily} used today, ${n(usage.left ?? 0)} left${usage.bank > 0 ? ` with the ${n(usage.bank)} you were given` : ""}.`}{" "}
        Reading labels, voice and typed sentences spend them.
      </p>
      {usage.features.length ? (
        <>
          <ul className="pt-2.5">
            {usage.features.map((f) => (
              <li key={f.feature} className="flex items-baseline justify-between gap-3 border-t border-hairline py-1.5 text-[0.9rem]">
                <span className="min-w-0 truncate">{NAMES[f.feature] ?? f.feature}</span>
                <span className="shrink-0 tabular-nums text-ink-dim">
                  {f.calls} × · {n(f.credits)}
                </span>
              </li>
            ))}
          </ul>
          <p className="pt-1.5 text-[0.8rem] text-ink-faint">The last 30 days: ${usage.costUsd.toFixed(usage.costUsd < 1 ? 3 : 2)} of model time.</p>
        </>
      ) : null}
    </section>
  );
}
