import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { sql } from "./db";
import type { Slug } from "./config";

export const SESSION_COOKIE = "tb_session";
const YEAR_SECONDS = 60 * 60 * 24 * 365;

export type User = { id: number; slug: Slug; displayName: string };

function secret(): string {
  const s = process.env.SESSION_SECRET;
  if (!s) throw new Error("SESSION_SECRET is not set");
  return s;
}

function hmac(value: string): string {
  return createHmac("sha256", secret()).update(value).digest("hex");
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export function signSession(userId: number): string {
  return `${userId}.${hmac(String(userId))}`;
}

export function verifySession(value: string | undefined): number | null {
  if (!value) return null;
  const [id, mac] = value.split(".");
  if (!id || !mac || !/^\d+$/.test(id)) return null;
  return safeEqual(mac, hmac(id)) ? Number(id) : null;
}

export async function setSessionCookie(userId: number) {
  const store = await cookies();
  store.set(SESSION_COOKIE, signSession(userId), {
    httpOnly: true,
    sameSite: "lax",
    // Plain HTTP over the LAN is how this gets tested on a phone in dev.
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: YEAR_SECONDS,
  });
}

export async function clearSessionCookie() {
  const store = await cookies();
  store.delete(SESSION_COOKIE);
}

export async function getUser(): Promise<User | null> {
  const store = await cookies();
  const id = verifySession(store.get(SESSION_COOKIE)?.value);
  if (id === null) return null;
  const rows = await sql<
    { id: number; slug: Slug; display_name: string }[]
  >`select id, slug, display_name from users where id = ${id}`;
  if (!rows.length) return null;
  return { id: rows[0].id, slug: rows[0].slug, displayName: rows[0].display_name };
}

/** Whose Google address this is, from `BEAR_EMAIL` and `BUNNY_EMAIL`: the only two people who can sign in. */
function slugOfEmail(email: string | null): Slug | null {
  if (!email) return null;
  for (const slug of ["bear", "bunny"] as const) {
    if (process.env[`${slug.toUpperCase()}_EMAIL`]?.trim().toLowerCase() === email.toLowerCase()) return slug;
  }
  return null;
}

/**
 * Who a Privy sign-in is: the person it is already bound to, or, the first
 * time, the person whose Google address it carries, who is bound to it from
 * then on. Anyone else is nobody. A wallet read on the way in is kept.
 */
export async function userByPrivy(id: { privyId: string; wallet: string | null; email: string | null }): Promise<(User & { wallet: string | null }) | null> {
  type Row = { id: number; slug: Slug; display_name: string; wallet: string | null };
  let rows = await sql<Row[]>`
    update users set wallet = coalesce(${id.wallet}, wallet) where privy_id = ${id.privyId} returning id, slug, display_name, wallet`;
  const slug = rows.length ? null : slugOfEmail(id.email);
  if (slug) {
    rows = await sql<Row[]>`
      update users set privy_id = ${id.privyId}, wallet = coalesce(${id.wallet}, wallet) where slug = ${slug} returning id, slug, display_name, wallet`;
  }
  if (!rows.length) return null;
  return { id: rows[0].id, slug: rows[0].slug, displayName: rows[0].display_name, wallet: rows[0].wallet };
}

/** The wallet Privy made for `me`, once it has. */
export async function walletOf(me: User): Promise<string | null> {
  const [row] = await sql<{ wallet: string | null }[]>`select wallet from users where id = ${me.id}`;
  return row?.wallet ?? null;
}

export async function bothUsers(): Promise<Record<Slug, User>> {
  const rows = await sql<
    { id: number; slug: Slug; display_name: string }[]
  >`select id, slug, display_name from users`;
  const out = {} as Record<Slug, User>;
  for (const r of rows) out[r.slug] = { id: r.id, slug: r.slug, displayName: r.display_name };
  return out;
}
