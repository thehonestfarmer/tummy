"use client";

import dynamic from "next/dynamic";

/** Privy's SDK only loads on the two screens that show it, and only in the browser. */
export const PrivyDoor = dynamic(() => import("./PrivySignIn"), { ssr: false });
