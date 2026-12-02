import "server-only";
import { PrivyClient } from "@privy-io/node";

/** Privy is how you sign in once your account is linked to it. Without its two settings the app is PIN-only, as before. */
export const privyAppId = () => process.env.PRIVY_APP_ID || null;

let client: PrivyClient | null = null;
function privy(): PrivyClient {
  const appId = process.env.PRIVY_APP_ID;
  const appSecret = process.env.PRIVY_APP_SECRET;
  if (!appId || !appSecret) throw new Error("Privy isn't set up on this server.");
  return (client ??= new PrivyClient({ appId, appSecret }));
}

export type PrivyIdentity = { privyId: string; wallet: string | null };

/**
 * Who a Privy access token belongs to, and the Ethereum wallet Privy keeps
 * for them. The token is checked against the app's keys; the wallet is read
 * from Privy, never taken from the browser's word.
 */
export async function privyIdentity(accessToken: string): Promise<PrivyIdentity> {
  let privyId: string;
  try {
    privyId = (await privy().utils().auth().verifyAccessToken(accessToken)).user_id;
  } catch {
    throw new Error("That sign-in has expired. Try again.");
  }
  let wallet: string | null = null;
  try {
    const user = await privy().users()._get(privyId);
    for (const a of user.linked_accounts) {
      if (a.type === "wallet" && a.chain_type === "ethereum" && "wallet_client_type" in a && a.wallet_client_type === "privy") {
        wallet = a.address;
        break;
      }
    }
  } catch (err) {
    // Signing in doesn't wait on the wallet: it is read again the next time.
    console.error("privy user lookup failed", err);
  }
  return { privyId, wallet };
}
