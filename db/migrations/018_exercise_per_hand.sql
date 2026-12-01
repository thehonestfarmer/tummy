/*
 * Whether an exercise's load is counted per hand has followed from its
 * equipment alone (§7.2): dumbbells and kettlebells yes, everything else no.
 * That is wrong for a goblet squat or a two-handed swing, which use one bell.
 * Null keeps the equipment's answer; true or false overrides it. Set over
 * MCP with update_exercise.
 */
alter table exercises add column if not exists per_hand boolean;
