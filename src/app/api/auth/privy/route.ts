import { NextResponse } from "next/server";
import { setSessionCookie, userByPrivy } from "@/lib/auth";
import { privyIdentity } from "@/lib/privy";

export const dynamic = "force-dynamic";

/**
 * The way in: takes a Privy access token from the browser after Google
 * sign-in, and sets the session cookie for whoever that is. Bunny and Bear
 * are known by their Google addresses (`BUNNY_EMAIL`, `BEAR_EMAIL`); any
 * other account is refused, so nobody new can let themselves in. Called
 * again from Settings, it only brings the wallet up to date.
 */
export async function POST(req: Request) {
  const { token } = (await req.json().catch(() => ({}))) as { token?: unknown };
  if (typeof token !== "string" || !token) return NextResponse.json({ error: "No sign-in was sent." }, { status: 400 });
  try {
    const user = await userByPrivy(await privyIdentity(token));
    if (!user) return NextResponse.json({ error: "That Google account isn't Bunny's or Bear's." }, { status: 403 });
    await setSessionCookie(user.id);
    return NextResponse.json({ slug: user.slug, displayName: user.displayName, wallet: user.wallet });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "That didn't work." }, { status: 400 });
  }
}
