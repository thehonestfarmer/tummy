"use client";

import dynamic from "next/dynamic";
import { DoorLoading } from "./SignInSteps";

/** Privy's SDK only loads on the two screens that show it, and only in the browser. */
export const PrivyDoor = dynamic(() => import("./PrivySignIn"), { ssr: false });

/** The same, for the front door, which shows its button or its steps while the SDK loads. */
export const PrivyFrontDoor = dynamic(() => import("./PrivySignIn"), { ssr: false, loading: () => <DoorLoading /> });
