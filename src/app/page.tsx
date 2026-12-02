import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth";
import { privyAppId } from "@/lib/privy";
import { PinPad } from "@/components/PinPad";
import { PrivyDoor } from "@/components/PrivyDoor";

export const dynamic = "force-dynamic";

/** The app's front door, and the installed app's start_url: straight to Today, ready to log. */
export default async function EnterPage() {
  if (await getUser()) redirect("/today");
  const appId = privyAppId();
  return <PinPad above={appId ? <PrivyDoor appId={appId} mode="enter" /> : undefined} />;
}
