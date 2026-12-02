-- Sign-in through Privy (healthspec.md §3, 2026-12-02). `privy_id` is the
-- Privy user this person signs in as, bound once from Settings while signed
-- in the old way. `wallet` is the embedded Ethereum wallet Privy made for
-- them: nothing is asked of it yet, it is who attestations will be about.
alter table users add column if not exists privy_id text unique;
alter table users add column if not exists wallet text;
