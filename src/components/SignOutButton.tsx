"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/** `first` runs before the session is dropped: ending the Google sign-in this phone holds, so the next one starts from Google. */
export function SignOutButton({ first }: { first?: () => Promise<unknown> }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  return (
    <button
      onClick={async () => {
        if (busy) return;
        setBusy(true);
        try {
          await first?.().catch(() => {});
          await fetch("/api/auth/logout", { method: "POST" });
          router.replace("/");
          router.refresh();
        } catch {
          setBusy(false);
        }
      }}
      disabled={busy}
      className="h-11 shrink-0 rounded-[10px] border border-hairline-strong px-4 text-[0.95rem] text-ink disabled:opacity-50"
    >
      {busy ? "…" : "Sign out"}
    </button>
  );
}
