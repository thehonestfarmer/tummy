import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth";
import { sessionToolsEnabled } from "@/lib/devtools";
import { privyAppId } from "@/lib/privy";
import { DevEnter } from "@/components/DevSessionBar";
import { PrivyFrontDoor } from "@/components/PrivyDoor";
import { TummyMark } from "@/components/TummyMark";

export const dynamic = "force-dynamic";

/**
 * The app's front door, and the installed app's start_url: signed in, straight
 * to Today, ready to log. Otherwise one button, Continue with Google
 * (healthspec.md §3). There is no PIN any more.
 */
export default async function EnterPage() {
  if (await getUser()) redirect("/today");
  const appId = privyAppId();
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center px-8">
      <div role="img" aria-label="Tummy" className="pb-12">
        <TummyMark className="h-16 w-[4.5rem]" />
      </div>
      {appId ? <PrivyFrontDoor appId={appId} mode="enter" /> : <p className="text-[0.9rem] text-ink-dim">Sign-in isn&apos;t set up on this server.</p>}
      {sessionToolsEnabled() ? <DevEnter /> : null}
    </div>
  );
}
