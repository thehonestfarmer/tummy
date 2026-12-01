/*
 * A routine can sit outside the rotation (healthspec.md §7.1): kettlebell
 * conditioning, a deload, a one-off. It is still there to start by name, but
 * it is never offered as what comes next, and doing it doesn't move the
 * rotation on. Every routine so far is in the rotation.
 */
alter table plans add column if not exists in_rotation boolean not null default true;
