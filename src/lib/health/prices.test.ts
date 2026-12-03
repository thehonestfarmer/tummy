import { expect, test } from "bun:test";
import { costMicroUsd } from "./prices";

test("tokens are priced per million", () => {
  // 2,000 in at $5 and 400 out at $25: one cent in, one cent out.
  expect(costMicroUsd({ model: "claude-opus-5", input: 2000, output: 400 })).toBe(20_000);
});

test("a cache read is a tenth of the input price, a write a quarter more", () => {
  expect(costMicroUsd({ model: "claude-opus-5", cacheRead: 1000, cacheWrite: 1000 })).toBe(500 + 6250);
});

test("a dated or suffixed name is priced as the longest name it starts with", () => {
  expect(costMicroUsd({ model: "claude-opus-5-5-20261001", input: 1000 })).toBe(4000);
  expect(costMicroUsd({ model: "claude-opus-5-20260801", input: 1000 })).toBe(5000);
});

test("speech is priced by the hour, and a short clip as ten seconds", () => {
  expect(costMicroUsd({ model: "whisper-large-v3-turbo", audioSeconds: 3600 })).toBe(40_000);
  expect(costMicroUsd({ model: "whisper-large-v3-turbo", audioSeconds: 3 })).toBe(112);
});

test("a model with no price is not guessed at", () => {
  expect(costMicroUsd({ model: "some-new-model", input: 1000 })).toBeNull();
});
