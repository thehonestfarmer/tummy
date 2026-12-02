"use client";

import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { DoorLoading } from "./SignInSteps";

/** Privy's SDK only loads on the two screens that show it, and only in the browser. */
export const PrivyDoor = dynamic(() => import("./PrivySignIn"), { ssr: false });

/** The same, for the front door, which shows its button or its steps while the SDK loads. */
export const PrivyFrontDoor = dynamic(() => import("./PrivySignIn"), { ssr: false, loading: () => <DoorLoading /> });

/**
 * Shows nothing. Mounted by the app's layout only while you have no wallet:
 * it has Privy make one behind whatever screen you are on, so signing in
 * never waits for it. Settings does the same itself, with its own copy of
 * Privy, so this one steps aside there.
 */
export function WalletMaker({ appId }: { appId: string }) {
  return usePathname() === "/settings" ? null : <PrivyDoor appId={appId} mode="background" />;
}
