"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { PrivyProvider, useLogin, usePrivy } from "@privy-io/react-auth";

/**
 * Privy's sign-in, in the two places it is used: the front door ("enter")
 * and Settings ("link", which binds a Privy sign-in to the account you are
 * already in). Privy shows its own sheet for email, Google and the rest, and
 * quietly makes each person an Ethereum wallet; this hands the result to the
 * server, which decides who that is (`/api/auth/privy`).
 *
 * Loaded only where it is shown (see PrivyDoor): Privy's SDK is large.
 */
function Inner({ mode, linked, wallet }: { mode: "enter" | "link"; linked: boolean; wallet: string | null }) {
  const router = useRouter();
  const { ready, authenticated, getAccessToken, logout } = usePrivy();
  // Privy also reports a sign-in it restored on load; only one you asked for is acted on.
  const asked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [now, setNow] = useState({ linked, wallet });

  async function exchange() {
    setBusy(true);
    setProblem("");
    try {
      const token = await getAccessToken();
      if (!token) throw new Error("That sign-in has expired. Try again.");
      const res = await fetch("/api/auth/privy", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
      const json = (await res.json().catch(() => ({}))) as { error?: string; wallet?: string | null };
      if (!res.ok) {
        // A sign-in the server won't take is dropped, so the next try can be a different account.
        if (res.status === 403) await logout().catch(() => {});
        throw new Error(json.error ?? "That didn't work.");
      }
      if (mode === "enter") {
        router.replace("/");
        router.refresh();
        return;
      }
      setNow({ linked: true, wallet: json.wallet ?? null });
      router.refresh();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "That didn't work.");
    }
    setBusy(false);
  }

  const { login } = useLogin({
    onComplete: () => {
      if (!asked.current) return;
      asked.current = false;
      void exchange();
    },
    onError: () => {
      asked.current = false;
    },
  });

  function go() {
    if (busy || !ready) return;
    // Linking a different sign-in means leaving the one this phone holds first.
    const swap = mode === "link" && now.linked && Boolean(now.wallet);
    if (authenticated && !swap) return void exchange();
    void (async () => {
      if (authenticated) await logout().catch(() => {});
      asked.current = true;
      login();
    })();
  }

  if (mode === "enter") {
    return (
      <div className="flex w-full max-w-[17rem] flex-col items-center pb-8">
        <button onClick={go} disabled={!ready || busy} className="h-12 w-full rounded-xl bg-ink text-[1rem] font-bold text-ground disabled:opacity-50">
          {busy ? "…" : "Sign in"}
        </button>
        {problem ? <p className="pt-2 text-center text-[0.85rem] leading-snug text-ink-dim">{problem}</p> : null}
        <p className="pt-5 text-[0.8rem] text-ink-faint">or your PIN, until you have linked a sign-in</p>
      </div>
    );
  }

  const short = now.wallet ? `${now.wallet.slice(0, 6)}…${now.wallet.slice(-4)}` : null;
  return (
    <section className="pt-6">
      <h2 className="text-[0.8rem] text-ink-faint">Sign-in</h2>
      <p className="pt-1.5 text-ink-dim">
        {now.linked
          ? `Linked. You sign in with email or Google now, and your PIN is retired.${short ? ` Wallet ${short}.` : " Your wallet will show here once it is made."}`
          : "Link an email or Google sign-in to your account. After that it replaces your PIN."}
      </p>
      <button onClick={go} disabled={!ready || busy} className="mt-2.5 h-11 rounded-[10px] border border-hairline-strong px-4 text-[0.95rem] text-ink disabled:opacity-50">
        {busy ? "…" : now.linked ? (short ? "Link a different sign-in" : "Check for my wallet") : "Link a sign-in"}
      </button>
      {now.linked && authenticated ? (
        <button onClick={() => void logout()} className="ml-3 h-11 text-[0.85rem] text-ink-dim underline decoration-hairline-strong underline-offset-4">
          Forget this sign-in on this phone
        </button>
      ) : null}
      {problem ? <p className="pt-2 text-[0.85rem] text-ink-dim">{problem}</p> : null}
    </section>
  );
}

export default function PrivySignIn({ appId, mode, linked = false, wallet = null }: { appId: string; mode: "enter" | "link"; linked?: boolean; wallet?: string | null }) {
  return (
    <PrivyProvider
      appId={appId}
      config={{
        appearance: { theme: "dark" },
        // A wallet for everyone who signs in, made without asking: nothing shows it yet.
        embeddedWallets: { ethereum: { createOnLogin: "users-without-wallets" } },
      }}
    >
      <Inner mode={mode} linked={linked} wallet={wallet} />
    </PrivyProvider>
  );
}
