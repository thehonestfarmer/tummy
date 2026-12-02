"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { PrivyProvider, useLoginWithOAuth, usePrivy } from "@privy-io/react-auth";

/**
 * Privy's sign-in, in the two places it shows: the front door ("enter") and
 * Settings ("wallet", which only says which wallet is yours). It is Google
 * only, behind our own button: Privy's sheet is never shown. The button goes
 * to Google and comes back to the same page, where Privy finishes the
 * sign-in and quietly makes the person an Ethereum wallet; this hands the
 * result to the server, which decides who that is (`/api/auth/privy`).
 *
 * Loaded only where it is shown (see PrivyDoor): Privy's SDK is large.
 */
function Inner({ mode, wallet }: { mode: "enter" | "wallet"; wallet: string | null }) {
  const router = useRouter();
  const { ready, authenticated, getAccessToken, logout } = usePrivy();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [mine, setMine] = useState(wallet);

  async function exchange(tries = 0): Promise<void> {
    setBusy(true);
    setProblem("");
    try {
      const token = await getAccessToken();
      if (!token) throw new Error("That sign-in has expired. Try again.");
      const res = await fetch("/api/auth/privy", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
      const json = (await res.json().catch(() => ({}))) as { error?: string; wallet?: string | null };
      if (!res.ok) {
        // An account the server won't take is dropped, so the next try can be a different one.
        if (res.status === 403) await logout().catch(() => {});
        throw new Error(json.error ?? "That didn't work.");
      }
      // The wallet is made a moment after the sign-in: look again for it, a few times, before moving on.
      if (!json.wallet && tries < 3) {
        await new Promise((r) => setTimeout(r, 2000));
        return exchange(tries + 1);
      }
      setMine(json.wallet ?? null);
      if (mode === "enter") {
        router.replace("/");
        router.refresh();
        return;
      }
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "That didn't work.");
    }
    setBusy(false);
  }

  // Fires on this page once Google has sent the browser back and Privy has finished. A sign-in
  // Privy merely restored on load is not one you just asked for, and is left alone.
  const { initOAuth, loading } = useLoginWithOAuth({
    onComplete: ({ wasAlreadyAuthenticated }) => {
      if (!wasAlreadyAuthenticated) void exchange();
    },
    onError: () => setProblem("Google sign-in didn't finish. Try again."),
  });
  const waiting = busy || loading;

  function go() {
    if (waiting || !ready) return;
    if (authenticated) return void exchange();
    setProblem("");
    void initOAuth({ provider: "google" }).catch(() => setProblem("Google sign-in didn't start. Try again."));
  }

  if (mode === "enter") {
    return (
      <div className="flex w-full max-w-[17rem] flex-col items-center">
        <button onClick={go} disabled={!ready || waiting} className="h-12 w-full rounded-xl bg-ink text-[1rem] font-bold text-ground disabled:opacity-50">
          {waiting ? "…" : "Continue with Google"}
        </button>
        <p className="min-h-10 pt-3 text-center text-[0.85rem] leading-snug text-ink-dim">{problem}</p>
      </div>
    );
  }

  return (
    <section className="pt-6">
      <h2 className="text-[0.8rem] text-ink-faint">Sign-in</h2>
      <p className="pt-1.5 text-ink-dim">
        You sign in with Google.{" "}
        {mine ? `Your wallet is ${mine.slice(0, 6)}…${mine.slice(-4)}.` : "Your wallet isn't made yet; it is the next time you sign in with Google."}
      </p>
      {!mine && authenticated ? (
        <button onClick={go} disabled={!ready || waiting} className="mt-2.5 h-11 rounded-[10px] border border-hairline-strong px-4 text-[0.95rem] text-ink disabled:opacity-50">
          {waiting ? "…" : "Check for my wallet"}
        </button>
      ) : null}
      {problem ? <p className="pt-2 text-[0.85rem] text-ink-dim">{problem}</p> : null}
    </section>
  );
}

export default function PrivySignIn({ appId, mode, wallet = null }: { appId: string; mode: "enter" | "wallet"; wallet?: string | null }) {
  return (
    <PrivyProvider
      appId={appId}
      config={{
        appearance: { theme: "dark" },
        // A wallet for everyone who signs in, made without asking: nothing shows it yet.
        embeddedWallets: { ethereum: { createOnLogin: "users-without-wallets" } },
      }}
    >
      <Inner mode={mode} wallet={wallet} />
    </PrivyProvider>
  );
}
