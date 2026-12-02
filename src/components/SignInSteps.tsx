"use client";

import { useSyncExternalStore } from "react";

/** Where a sign-in has got to, in the order it happens. */
export const STEPS = [
  { key: "google", label: "Opening Google" },
  { key: "privy", label: "Confirming it's you with Google" },
  { key: "account", label: "Finding your account" },
  { key: "wallet", label: "Setting up your wallet" },
  { key: "opening", label: "Opening Tummy" },
] as const;
export type Step = (typeof STEPS)[number]["key"];

/** Google sends the browser back to the page it left, with its answer in the address. */
export const backFromGoogle = () => new URLSearchParams(window.location.search).has("privy_oauth_code");

export const DOOR_BUTTON = "h-12 w-full rounded-xl bg-ink text-[1rem] font-bold text-ground disabled:opacity-50";

/** Every step a sign-in goes through, so a slow one is seen to be moving and says which it is. */
export function SignInSteps({ step }: { step: Step }) {
  const at = STEPS.findIndex((x) => x.key === step);
  return (
    <ol aria-live="polite" className="flex w-full flex-col gap-2.5">
      {STEPS.map((x, i) =>
        // The wallet is only made once, so its line only shows when it is the wait.
        x.key === "wallet" && step !== "wallet" ? null : (
          <li key={x.key} className="flex items-center gap-3 text-[0.95rem]" style={{ color: i < at ? "var(--ink-dim)" : i === at ? "var(--ink)" : "var(--ink-faint)" }}>
            <span aria-hidden className={`flex h-5 w-5 shrink-0 items-center justify-center text-[0.85rem] ${i === at ? "animate-pulse" : ""}`}>
              {i < at ? "✓" : i === at ? "●" : "○"}
            </span>
            {x.label}
            {i === at ? "…" : ""}
          </li>
        ),
      )}
    </ol>
  );
}

const never = () => () => {};

/**
 * The front door while Privy's code is still loading: the button, not yet
 * pressable, or, back from Google, the steps already under way, so the
 * return never opens on an empty screen.
 */
export function DoorLoading() {
  const back = useSyncExternalStore(never, backFromGoogle, () => false);
  return (
    <div className="flex w-full max-w-[17rem] flex-col items-center">
      {back ? (
        <SignInSteps step="privy" />
      ) : (
        <button disabled className={DOOR_BUTTON}>
          Continue with Google
        </button>
      )}
      <p className="min-h-10 pt-3" />
    </div>
  );
}
