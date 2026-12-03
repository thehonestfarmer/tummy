/**
 * What each model costs, in US dollars per million tokens (per hour for
 * speech), as the providers listed them on 2026-12-03 (healthspec.md §9.1).
 * A dollar per million tokens is a millionth of a dollar per token, which is
 * the unit everything here is counted in.
 *
 * A model missing from this table is still counted, with no cost: add it
 * here and its calls can be priced from the tokens already stored.
 */

type TokenPrice = { input: number; output: number; cacheRead?: number; cacheWrite?: number };

const TOKENS: Record<string, TokenPrice> = {
  // Anthropic. A cache read is a tenth of the input price, a cache write a quarter more.
  "claude-fable-5": { input: 10, output: 50 },
  "claude-opus-5-5": { input: 4, output: 20 },
  "claude-opus-5": { input: 5, output: 25 },
  "claude-opus-4": { input: 5, output: 25 },
  "claude-sonnet-5": { input: 2, output: 10 },
  "claude-sonnet-4-6": { input: 3, output: 15 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "claude-haiku-4-5": { input: 1, output: 5 },
  // Google, paid tier, prompts under 200k tokens. Thinking is billed as output.
  "gemini-4-carbon": { input: 4, output: 20 },
  "gemini-4-neon": { input: 3, output: 15 },
  "gemini-4-hydrogen": { input: 1.5, output: 7.5 },
  "gemini-3.8-flash": { input: 0.75, output: 3.75 },
  "gemini-3.6-flash": { input: 0.75, output: 3.75 },
  "gemini-3.5-flash-lite": { input: 0.3, output: 2.5 },
  "gemini-3.1-pro": { input: 2, output: 12 },
  "gemini-3.1-flash-lite": { input: 0.25, output: 1.5 },
  "gemini-3-flash": { input: 0.5, output: 3 },
  "gemini-2.5-flash-lite": { input: 0.1, output: 0.4 },
  // Groq.
  "openai/gpt-oss-20b": { input: 0.17, output: 0.36 },
  "openai/gpt-oss-120b": { input: 0.33, output: 0.71 },
};

/** Dollars per hour of audio. */
const SPEECH: Record<string, number> = {
  "whisper-large-v3-turbo": 0.04,
  "whisper-large-v3": 0.111,
};

/** Groq bills a short clip as this many seconds. */
const SPEECH_MIN_SECONDS = 10;

/** The entry for a model, by its name or by the longest listed name it starts with ("claude-opus-5-20261001"). */
function find<T>(table: Record<string, T>, model: string): T | null {
  if (table[model]) return table[model];
  const key = Object.keys(table)
    .filter((k) => model.startsWith(k))
    .sort((a, b) => b.length - a.length)[0];
  return key ? table[key] : null;
}

export type Counted = {
  model: string;
  /** Input tokens billed at the full price: not the ones read from or written to a cache. */
  input?: number;
  cacheRead?: number;
  cacheWrite?: number;
  /** Output tokens, thinking included. */
  output?: number;
  audioSeconds?: number;
};

/** What a call cost, in millionths of a dollar, or null for a model with no price here. */
export function costMicroUsd(c: Counted): number | null {
  if (c.audioSeconds !== undefined) {
    const perHour = find(SPEECH, c.model);
    if (perHour === null) return null;
    return Math.ceil((Math.max(c.audioSeconds, SPEECH_MIN_SECONDS) / 3600) * perHour * 1_000_000);
  }
  const p = find(TOKENS, c.model);
  if (!p) return null;
  return Math.ceil(
    (c.input ?? 0) * p.input +
      (c.cacheRead ?? 0) * (p.cacheRead ?? p.input * 0.1) +
      (c.cacheWrite ?? 0) * (p.cacheWrite ?? p.input * 1.25) +
      (c.output ?? 0) * p.output,
  );
}

/** A credit is a tenth of a cent of what a person is charged. */
export const MICROUSD_PER_CREDIT = 1000;
