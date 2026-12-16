/**
 * Hazard phase, companions, enemy squads and the round-1 exploration skill
 * suggestion.
 */
import assert from "node:assert/strict";

let scenarios = 0;
const scenario = async (name, fn) => {
  try {
    await fn();
    scenarios += 1;
  } catch (error) {
    error.message = `${name}: ${error.message}`;
    throw error;
  }
};

const settings = new Map();
globalThis.Hooks = { callAll: () => {}, on: () => {} };
globalThis.game = {
  user: { id: "gm", isGM: true },
  settings: { get: (_module, key) => settings.get(key) },
  i18n: { localize: (key) => key, has: () => false, format: (key) => key },
  actors: { get: () => null },
};

const { PHASES, nextPhase, nextPhaseFor, combatantPhase, createState, normalizeState, submitResult } =
  await import("../scripts/state.js");
const { buildRosterIds, isLifecyclePhase } = await import("../scripts/lifecycle.js");
const groups = await import("../scripts/groups.js");
const { withAutoCompanionLinks, identicalEnemyGroups, familiarMasterCombatantId } = await import("../scripts/groups-combat.js");
const { combatantSide, explorationSkillFor, suggestedSkillFor, EXPLORATION_INITIATIVE_SKILLS } = await import("../scripts/utils.js");
const { buildPhaseTimingSummary, phaseTimingSummaryHTML } = await import("../scripts/phase-timing.js");
const { placeLateArrivals } = await import("../scripts/placement-editor.js");
const { REQUESTS, SETTINGS } = await import("../scripts/constants.js");

// --- Fixtures ----------------------------------------------------------------
const actor = (type, extra = {}) => ({ type, system: { details: {} }, statuses: new Set(), ...extra });
const combatant = (id, a, extra = {}) => ({ id, actor: a, actorId: a?.id ?? null, name: id, token: { disposition: -1 }, ...extra });
const combatOf = (...list) => {
  const map = new Map(list.map((c) => [c.id, c]));
  return { id: "combat", combatants: Object.assign([...list], { get: (id) => map.get(id) }) };
};
const pc = (id) => combatant(id, actor("character", { id: `actor-${id}`, hasPlayerOwner: true }));
const goblin = (id) => combatant(id, actor("npc", { id: "actor-goblin" }));
const orc = (id) => combatant(id, actor("npc", { id: "actor-orc" }));
const trap = (id) => combatant(id, actor("hazard", { id: `actor-${id}` }));

const rolled = (state, id, total, phase) => {
  state.results[id] = { total, skill: "perception", label: "Perception", phase, round: state.round, at: 1 };
};

// --- Hazard phase ------------------------------------------------------------
await scenario("hazard phase sits after Rearguard and is skipped without hazards", () => {
  assert.equal(nextPhase(PHASES.REARGUARD), PHASES.HAZARD);
  assert.equal(nextPhase(PHASES.HAZARD), PHASES.INITIATIVE);
  assert.equal(nextPhaseFor(PHASES.REARGUARD, { hasHazards: true }), PHASES.HAZARD);
  assert.equal(nextPhaseFor(PHASES.REARGUARD, { hasHazards: false }), PHASES.INITIATIVE);
  assert.equal(nextPhaseFor(PHASES.HAZARD, { hasHazards: true }), PHASES.INITIATIVE);
  assert.equal(isLifecyclePhase(PHASES.HAZARD), true);
});

await scenario("hazards and traps get their own lane and roster", () => {
  const spikes = trap("spikes");
  assert.equal(combatantSide(spikes), "hazard");
  const state = createState();
  assert.equal(combatantPhase(state, "spikes", "hazard"), PHASES.HAZARD);
  const roster = buildRosterIds([
    { id: "spikes", phase: PHASES.HAZARD, initiativeTotal: 12 },
    { id: "blade", phase: PHASES.HAZARD, initiativeTotal: 20 },
    { id: "gob", phase: PHASES.ENEMY, initiativeTotal: 30 },
  ], PHASES.HAZARD);
  assert.deepEqual(roster, ["blade", "spikes"]);
  assert.deepEqual(buildRosterIds([{ id: "spikes", phase: PHASES.HAZARD }], PHASES.ENEMY), []);
});

await scenario("a hazard added mid-Enemy phase does not join the Enemy roster", () => {
  const state = createState({ round: 2 });
  state.phase = PHASES.ENEMY;
  state.lifecycle = { status: "open", phase: PHASES.ENEMY, round: 2, roster: ["gob"], turns: {} };
  const result = placeLateArrivals(state, [{ id: "spikes", side: "hazard", available: true }]);
  assert.deepEqual(result.joined, []);
  assert.deepEqual(result.placed, []);
});

await scenario("phase timing keeps hazard time separate from the party", () => {
  const records = [
    { id: "v1", phase: "vanguard", round: 1, totalMs: 30000, participants: [{ id: "a", label: "Ava", side: "party" }] },
    { id: "e1", phase: "enemy", round: 1, totalMs: 20000, participants: [{ id: "g", label: "Goblin", side: "enemy" }] },
    { id: "h1", phase: "hazard", round: 1, totalMs: 5000, participants: [{ id: "t", label: "Spike Trap", side: "enemy" }] },
  ];
  const summary = buildPhaseTimingSummary(records, { now: 0 });
  assert.equal(summary.partyPhaseCount, 1);
  assert.equal(summary.partyTotalMs, 30000);
  assert.equal(summary.hazardPhaseCount, 1);
  assert.equal(summary.hazardTotalMs, 5000);
  assert.equal(summary.totalMs, 55000);
  assert.equal(summary.fastest.phase, "vanguard");
  assert.match(phaseTimingSummaryHTML(records, { now: 0 }), /Hazard phase total/);
});

// --- Companions --------------------------------------------------------------
await scenario("a companion shares its master's lane, including Delay", () => {
  let state = createState({ round: 1, enemyDC: 15 });
  rolled(state, "ava", 20, PHASES.VANGUARD);
  state = groups.withCompanionLink(state, "owl", "ava");
  assert.equal(combatantPhase(state, "owl", "party"), PHASES.VANGUARD);
  state.results.ava.phase = PHASES.REARGUARD;
  assert.equal(combatantPhase(state, "owl", "party"), PHASES.REARGUARD);
  state.results.ava.phase = PHASES.VANGUARD;
  state.delayed = { ava: { round: 1 } };
  assert.equal(combatantPhase(state, "owl", "party"), PHASES.REARGUARD);
});

await scenario("familiars link to their master automatically unless detached", () => {
  const master = pc("ava");
  const owl = combatant("owl", actor("familiar", { id: "actor-owl", hasPlayerOwner: true, master: { id: "actor-ava" } }));
  const combat = combatOf(master, owl, goblin("g1"));
  assert.equal(familiarMasterCombatantId(combat, owl), "ava");
  const linked = withAutoCompanionLinks(combat, createState());
  assert.deepEqual(linked.linked, ["owl"]);
  assert.deepEqual(groups.linkFor(linked.state, "owl"), { leader: "ava", kind: "companion", side: "party" });

  const detached = groups.withoutLink(linked.state, "owl");
  assert.equal(groups.isFollower(detached, "owl"), false);
  assert.equal(detached.unlinked.owl, true);
  assert.deepEqual(withAutoCompanionLinks(combat, detached).linked, [], "a detached familiar stays detached");
});

await scenario("followers are listed straight after their leader", () => {
  let state = createState();
  state = groups.withCompanionLink(state, "owl", "ava");
  assert.deepEqual(groups.orderFollowersAfterLeaders(["ava", "bo", "owl"], state), ["ava", "owl", "bo"]);
  // A follower whose leader isn't in the roster keeps its place.
  assert.deepEqual(groups.orderFollowersAfterLeaders(["owl", "bo"], state), ["owl", "bo"]);
  assert.deepEqual(groups.groupIds(state, "owl"), ["ava", "owl"]);
  assert.equal(groups.leaderOf(state, "owl"), "ava");
});

// --- Squads ------------------------------------------------------------------
await scenario("identical enemies group into squads; others stay single", () => {
  const combat = combatOf(pc("ava"), goblin("g1"), goblin("g2"), goblin("g3"), orc("o1"), trap("spikes"));
  const found = identicalEnemyGroups(combat, createState());
  assert.deepEqual(found, [["g1", "g2", "g3"]]);
  let state = createState();
  for (const members of found) state = groups.withSquad(state, members, members[0]);
  assert.deepEqual(groups.followersOf(state, "g1"), ["g2", "g3"]);
  assert.equal(combatantPhase(state, "g3", "enemy"), PHASES.ENEMY);
  assert.deepEqual(identicalEnemyGroups(combat, state), [], "already grouped");

  // A new identical arrival is folded into the existing squad.
  const bigger = combatOf(...combat.combatants, goblin("g4"));
  const regroup = identicalEnemyGroups(bigger, state);
  assert.deepEqual(regroup, [["g1", "g2", "g3", "g4"]]);
});

await scenario("leaving, splitting and losing a squad leader", () => {
  let state = groups.withSquad(createState(), ["g1", "g2", "g3"], "g1");
  const left = groups.withoutLink(state, "g2");
  assert.deepEqual(groups.followersOf(left, "g1"), ["g3"]);
  assert.equal(left.unlinked?.g2, undefined, "squad members aren't marked as detached companions");

  const leaderLeft = groups.withoutLink(state, "g1");
  assert.equal(groups.isFollower(leaderLeft, "g1"), false);
  assert.deepEqual(groups.followersOf(leaderLeft, "g2"), ["g3"], "next member leads");

  const split = groups.withoutSquad(state, "g3");
  assert.deepEqual(groups.followersOf(split, "g1"), []);

  // The leader is deleted from the combat: normalization promotes g2.
  const normalized = normalizeState(state, { combatantIds: ["g2", "g3"] });
  assert.deepEqual(groups.followersOf(normalized, "g2"), ["g3"]);
  assert.equal(groups.isFollower(normalized, "g2"), false);
});

await scenario("links survive normalization and never chain", () => {
  const raw = createState();
  raw.links = {
    owl: { leader: "ava", kind: "companion", side: "party" },
    cat: { leader: "owl", kind: "companion", side: "party" },
    self: { leader: "self", kind: "squad" },
    gone: { leader: "missing", kind: "companion" },
  };
  raw.unlinked = { rat: true };
  const normalized = normalizeState(raw, { combatantIds: ["ava", "owl", "cat", "self", "gone", "rat"] });
  assert.deepEqual(Object.keys(normalized.links), ["owl"]);
  assert.deepEqual(normalized.unlinked, { rat: true });
});

await scenario("merging squads keeps one leader", () => {
  let state = groups.withSquad(createState(), ["g1", "g2"], "g1");
  state = groups.withSquad(state, ["g3", "g4"], "g3");
  state = groups.withSquad(state, ["g1", "g3"], "g1");
  assert.deepEqual(groups.followersOf(state, "g1").sort(), ["g2", "g3", "g4"]);
  assert.equal(groups.isFollower(state, "g1"), false);
});

await scenario("group requests and the Auto Squads setting exist", () => {
  for (const key of ["GROUP_COMPANION", "GROUP_SQUAD", "GROUP_UNLINK", "GROUP_SPLIT", "GROUP_IDENTICAL"]) {
    assert.equal(typeof REQUESTS[key], "string", key);
  }
  assert.equal(SETTINGS.AUTO_SQUADS, "autoSquads");
});

// --- Round-1 exploration skill -----------------------------------------------
const explorer = (activitySlug, activityName) => {
  const items = new Map([["i1", { name: activityName, slug: activitySlug }]]);
  return {
    id: "ava",
    actor: {
      type: "character",
      system: { exploration: ["i1"] },
      items: { get: (id) => items.get(id) },
      getFlag: () => "athletics",
      skills: {
        stealth: { label: "Stealth", mod: 9 },
        survival: { label: "Survival", mod: 3 },
        athletics: { label: "Athletics", mod: 4 },
      },
      perception: { label: "Perception", mod: 5 },
    },
  };
};

await scenario("Avoid Notice suggests Stealth in round 1 only", () => {
  const ava = explorer("avoid-notice", "Avoid Notice");
  assert.deepEqual(explorationSkillFor(ava, { round: 1 }), { skill: "stealth", activity: "Avoid Notice" });
  assert.equal(suggestedSkillFor(ava, { round: 1, suggestedSkill: "last-used" }), "stealth");
  assert.equal(explorationSkillFor(ava, { round: 2 }), null);
  assert.equal(suggestedSkillFor(ava, { round: 2, suggestedSkill: "last-used" }), "athletics", "later rounds use the habit");
  assert.equal(suggestedSkillFor(ava, { round: 1, suggestedSkill: "athletics" }), "athletics", "a GM pick wins");
});

await scenario("Search and Scout suggest Perception; Track suggests Survival", () => {
  assert.equal(explorationSkillFor(explorer("search", "Search"), { round: 1 }).skill, "perception");
  assert.equal(explorationSkillFor(explorer("scout", "Scout"), { round: 1 }).skill, "perception");
  assert.equal(explorationSkillFor(explorer("track", "Track"), { round: 1 }).skill, "survival");
  assert.equal(explorationSkillFor(explorer("", "Avoid Notice"), { round: 1 }).skill, "stealth", "name fallback");
  assert.equal(explorationSkillFor(explorer("hustle", "Hustle"), { round: 1 }), null);
  assert.equal(EXPLORATION_INITIATIVE_SKILLS["avoid-notice"], "stealth");
});

await scenario("an exploration roll doesn't become the remembered skill", () => {
  const state = createState({ round: 1 });
  state.lastSkills = { ava: "athletics" };
  const kept = submitResult(state, "ava", { total: 20, skill: "stealth", remember: false });
  assert.equal(kept.lastSkills.ava, "athletics");
  const learned = submitResult(state, "ava", { total: 20, skill: "stealth" });
  assert.equal(learned.lastSkills.ava, "stealth");
});

console.log(`NelTempo groups, hazards and exploration tests passed (${scenarios} scenarios).`);
