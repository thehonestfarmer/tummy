import { NextResponse } from "next/server";
import { getUser, linkPrivy, setSessionCookie, userByPrivy } from "@/lib/auth";
import { privyIdentity } from "@/lib/privy";

export const dynamic = "force-dynamic";

/**
 * Takes a Privy access token from the browser. Signed in already, it links
 * that Privy sign-in to you (Settings). Signed out, it signs in whoever the
 * sign-in is linked to, with the same session cookie the PIN gave; a Privy
 * account linked to nobody is refused, so nobody new can let themselves in.
 */
export async function POST(req: Request) {
  const { token } = (await req.json().catch(() => ({}))) as { token?: unknown };
  if (typeof token !== "string" || !token) return NextResponse.json({ error: "No sign-in was sent." }, { status: 400 });
  try {
    const { privyId, wallet } = await privyIdentity(token);
    const me = await getUser();
    if (me) {
      await linkPrivy(me, privyId, wallet);
      return NextResponse.json({ linked: true, wallet });
    }
    const user = await userByPrivy(privyId, wallet);
    if (!user) {
      return NextResponse.json(
        { error: "That Google account isn't linked to Bunny or Bear yet. Enter with your PIN, then link it in Settings." },
        { status: 403 },
      );
    }
    await setSessionCookie(user.id);
    return NextResponse.json({ slug: user.slug, displayName: user.displayName });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "That didn't work." }, { status: 400 });
  }
}
