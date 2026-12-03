-- What the models cost, per call, and who it is charged to (healthspec.md
-- §9.1, 2026-12-03). Every call to Claude, Gemini or Groq writes one row
-- here: the tokens are kept so a call can be priced again if a price was
-- wrong, and `cost_microusd` is what it cost at the price known that day
-- (null for a model with no price on file).
--
-- `charge_microusd` is what the person is charged: the cost times the
-- markup. 1 credit is 1000 of them, a tenth of a cent. `from_bank` is the
-- part of the charge that today's allowance didn't cover, taken from what
-- the person was granted.
create table if not exists model_calls (
  id                 bigserial primary key,
  user_id            integer references users(id) on delete set null,
  feature            text not null,
  provider           text not null,
  model              text not null,
  input_tokens       integer not null default 0,
  cache_read_tokens  integer not null default 0,
  cache_write_tokens integer not null default 0,
  output_tokens      integer not null default 0,
  audio_seconds      real,
  cost_microusd      bigint,
  charge_microusd    bigint not null default 0,
  from_bank          bigint not null default 0,
  local_date         date not null,
  created_at         timestamptz not null default now()
);
create index if not exists model_calls_user_date on model_calls (user_id, local_date);

-- Credits given outright: a first week, and later what a logged workout
-- earns. They are spent only once the day's allowance has run out.
create table if not exists credit_grants (
  id         bigserial primary key,
  user_id    integer not null references users(id) on delete cascade,
  credits    integer not null,
  reason     text not null,
  created_at timestamptz not null default now()
);

-- Credits a person may spend each day, back in full at midnight in the
-- app's anchor zone. Null means nothing is held back: calls are counted and
-- never refused.
alter table users add column if not exists daily_credits integer;
