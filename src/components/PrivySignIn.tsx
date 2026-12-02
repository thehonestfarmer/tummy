"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { PrivyProvider, useCreateWallet, useLoginWithOAuth, usePrivy } from "@privy-io/react-auth";
import { SignOutButton } from "./SignOutButton";
import { DOOR_BUTTON, SignInSteps, backFromGoogle, type Step } from "./SignInSteps";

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
/** "enter" is the front door, "wallet" is Settings, and "background" shows nothing: it only makes a missing wallet (see WalletMaker). */
type Mode = "enter" | "wallet" | "background";

function Inner({ mode, wallet }: { mode: Mode; wallet: string | null }) {
  const router = useRouter();
  const { ready, authenticated, getAccessToken, logout } = usePrivy();
  const { createWallet } = useCreateWallet();
  // Null when nothing is under way. Back from Google, the page opens already on the second step.
  const [step, setStep] = useState<Step | null>(() => (backFromGoogle() ? "privy" : null));
  const [problem, setProblem] = useState("");
  const [mine, setMine] = useState(wallet);

  function failed(message: string) {
    setProblem(message);
    setStep(null);
  }

  async function exchange(tries = 0): Promise<void> {
    setProblem("");
    if (tries === 0) setStep("account");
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
      // Privy doesn't make a wallet by itself when the sign-in runs behind our own button, so it is
      // asked to, once, and the server looks again. Never on the way in: that takes several seconds
      // on a phone, so the front door goes straight on and the app makes it behind the first screen.
      if (!json.wallet && tries === 0 && mode !== "enter") {
        const made = await createWallet().then(
          () => true,
          (err) => (console.error("wallet not made", err), false),
        );
        if (made) return exchange(1);
      }
      setMine(json.wallet ?? null);
      if (mode === "enter") {
        setStep("opening");
        router.replace("/");
        router.refresh();
        return;
      }
      setStep(null);
      // The layout stops asking for a wallet once there is one.
      if (mode === "background" && json.wallet) router.refresh();
    } catch (err) {
      failed(err instanceof Error ? err.message : "That didn't work.");
    }
  }

  // Fires on this page once Google has sent the browser back and Privy has finished. A sign-in
  // Privy merely restored on load is not one you just asked for, and is left alone.
  const { initOAuth } = useLoginWithOAuth({
    onComplete: ({ wasAlreadyAuthenticated }) => {
      if (!wasAlreadyAuthenticated) void exchange();
    },
    onError: () => failed("Google sign-in didn't finish. Try again."),
  });
  const waiting = step !== null;

  // Back from Google with an answer Privy never settles: say so, and offer the button again.
  useEffect(() => {
    if (step !== "privy") return;
    const t = setTimeout(() => failed("Google sign-in didn't finish. Try again."), 25_000);
    return () => clearTimeout(t);
  }, [step]);

  // Someone without a wallet gets theirs without asking, once: behind any screen, or in Settings.
  const tried = useRef(false);
  const exchangeRef = useRef(exchange);
  useEffect(() => {
    exchangeRef.current = exchange;
  });
  useEffect(() => {
    if (mode === "enter" || mine || !ready || !authenticated || tried.current) return;
    const t = setTimeout(() => {
      tried.current = true;
      void exchangeRef.current();
    }, 0);
    return () => clearTimeout(t);
  }, [mode, mine, ready, authenticated]);

  function go() {
    if (waiting || !ready) return;
    if (authenticated) return void exchange();
    setProblem("");
    setStep("google");
    void initOAuth({ provider: "google" }).catch(() => failed("Google sign-in didn't start. Try again."));
  }

  if (mode === "background") return null;

  if (mode === "enter") {
    return (
      <div className="flex w-full max-w-[17rem] flex-col items-center">
        {step === null ? (
          <button onClick={go} disabled={!ready} className={DOOR_BUTTON}>
            Continue with Google
          </button>
        ) : (
          <SignInSteps step={step} />
        )}
        <p className="min-h-10 pt-3 text-center text-[0.85rem] leading-snug text-ink-dim">{problem}</p>
      </div>
    );
  }

  return (
    <section className="pt-6">
      <h2 className="text-[0.8rem] text-ink-faint">Sign-in</h2>
      <p className="pt-1.5 text-ink-dim">
        You sign in with Google.{" "}
        {mine ? `Your wallet is ${mine.slice(0, 6)}…${mine.slice(-4)}.` : "Your wallet isn't made yet."}
      </p>
      {!mine && authenticated ? (
        <button onClick={go} disabled={!ready || waiting} className="mt-2.5 h-11 rounded-[10px] border border-hairline-strong px-4 text-[0.95rem] text-ink disabled:opacity-50">
          {waiting ? "…" : "Make my wallet"}
        </button>
      ) : null}
      {problem ? <p className="pt-2 text-[0.85rem] text-ink-dim">{problem}</p> : null}
      <div className="pt-3">
        <SignOutButton first={logout} />
      </div>
    </section>
  );
}

export default function PrivySignIn({ appId, mode, wallet = null }: { appId: string; mode: Mode; wallet?: string | null }) {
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
