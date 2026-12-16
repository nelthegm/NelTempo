/**
 * Expedition 33-feel features: client events / integration hooks, phase
 * banners, the "your turn" cue, and portrait status (health, conditions,
 * reaction).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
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

// Minimal Foundry globals for the modules under test.
const hookCalls = [];
const settings = new Map();
globalThis.Hooks = {
  callAll: (name, payload) => hookCalls.push({ name, payload }),
  on: () => {},
};
globalThis.game = {
  user: { id: "player1", isGM: false },
  settings: { get: (_module, key) => settings.get(key) },
  i18n: null,
};

const { NELTEMPO_EVENTS, diffEvents, eventSnapshot, eventPayload, primeCombatEvents, trackCombatEvents, resetCombatEventsForTests } =
  await import("../scripts/events.js");
const { bannerContent, bannerHTML, BANNER_SETTLE_MS } = await import("../scripts/banners.js");
const { shouldGlowYourTurn, TURN_CUE_SOUND } = await import("../scripts/turn-cue.js");
const portraitStatus = await import("../scripts/portrait-status.js");
const { withReactionsRestored } = await import("../scripts/controller.js");
const { normalizeState } = await import("../scripts/state.js");
const { TURN_CUES, ENEMY_HEALTH_MODES, SETTINGS, REQUESTS } = await import("../scripts/constants.js");

const lifecycle = (roster, ended = [], extra = {}) => ({
  status: "open",
  roster,
  turns: Object.fromEntries(ended.map((id) => [id, { startStatus: "completed", endStatus: "completed", ended: true }])),
  ...extra,
});
const state = (phase, round, { roster = [], ended = [], active = null, delayed = {} } = {}) => ({
  phase,
  round,
  activeCombatantId: active,
  delayed,
  lifecycle: phase === "initiative" ? null : lifecycle(roster, ended),
});

// --- Event diffing --------------------------------------------------------
await scenario("a client seeing a combat for the first time announces nothing", () => {
  assert.deepEqual(diffEvents(undefined, eventSnapshot(state("vanguard", 2, { roster: ["a"] }))), []);
});
await scenario("starting NelTempo announces combat, round 1 and Initiative", () => {
  const types = diffEvents(null, eventSnapshot(state("initiative", 1))).map((e) => e.type);
  assert.deepEqual(types, [NELTEMPO_EVENTS.COMBAT_STARTED, NELTEMPO_EVENTS.ROUND_STARTED, NELTEMPO_EVENTS.PHASE_STARTED]);
});
await scenario("phase change carries the roster", () => {
  const events = diffEvents(eventSnapshot(state("initiative", 1)), eventSnapshot(state("vanguard", 1, { roster: ["a", "b"] })));
  assert.deepEqual(events, [{ type: NELTEMPO_EVENTS.PHASE_STARTED, round: 1, phase: "vanguard", roster: ["a", "b"] }]);
});
await scenario("new round announces round then phase", () => {
  const events = diffEvents(eventSnapshot(state("rearguard", 1, { roster: ["c"] })), eventSnapshot(state("initiative", 2)));
  assert.deepEqual(events.map((e) => e.type), [NELTEMPO_EVENTS.ROUND_STARTED, NELTEMPO_EVENTS.PHASE_STARTED]);
});
await scenario("claim, delay and end within a phase", () => {
  const a = eventSnapshot(state("vanguard", 1, { roster: ["a", "b"] }));
  const claimed = eventSnapshot(state("vanguard", 1, { roster: ["a", "b"], active: "a" }));
  assert.deepEqual(diffEvents(a, claimed), [{ type: NELTEMPO_EVENTS.TURN_CLAIMED, round: 1, phase: "vanguard", combatantId: "a" }]);
  const delayed = eventSnapshot(state("vanguard", 1, { roster: ["a", "b"], active: null, delayed: { a: { round: 1 } } }));
  assert.deepEqual(diffEvents(claimed, delayed).map((e) => e.type), [NELTEMPO_EVENTS.TURN_DELAYED]);
  const ended = eventSnapshot(state("vanguard", 1, { roster: ["a", "b"], ended: ["b"] }));
  assert.deepEqual(diffEvents(a, ended), [{ type: NELTEMPO_EVENTS.TURN_ENDED, round: 1, phase: "vanguard", combatantId: "b" }]);
});
await scenario("a phase's finished turns aren't re-announced in the next phase", () => {
  const before = eventSnapshot(state("vanguard", 1, { roster: ["a"], ended: ["a"] }));
  const after = eventSnapshot(state("enemy", 1, { roster: ["x"], ended: [] }));
  assert.deepEqual(diffEvents(before, after).map((e) => e.type), [NELTEMPO_EVENTS.PHASE_STARTED]);
});
await scenario("state removed means combat ended", () => {
  assert.deepEqual(diffEvents(eventSnapshot(state("enemy", 3)), null), [{ type: NELTEMPO_EVENTS.COMBAT_ENDED, round: 3, phase: "enemy" }]);
});

function fakeCombat(id, initialState, combatants) {
  const map = new Map(combatants.map((c) => [c.id, c]));
  return {
    id,
    state: initialState,
    combatants: { get: (key) => map.get(key) ?? null },
    getFlag() {
      return this.state;
    },
  };
}
const ownCombatant = { id: "a", visible: true, isOwner: true, tokenId: "tokA", actor: { id: "actA" } };
const hiddenEnemy = { id: "h", visible: false, isOwner: false, tokenId: "tokH", actor: { id: "actH" } };

await scenario("payloads hide combatants the viewer can't see", () => {
  const combat = fakeCombat("c1", null, [ownCombatant, hiddenEnemy]);
  const visible = eventPayload(combat, { type: NELTEMPO_EVENTS.TURN_CLAIMED, round: 1, phase: "vanguard", combatantId: "a" });
  assert.deepEqual(visible, { combatId: "c1", round: 1, phase: "vanguard", combatantId: "a", actorId: "actA", tokenId: "tokA", ownedByViewer: true });
  const hidden = eventPayload(combat, { type: NELTEMPO_EVENTS.TURN_CLAIMED, round: 1, phase: "enemy", combatantId: "h" });
  assert.equal(hidden.combatantId, null);
  assert.equal(hidden.actorId, null);
  assert.equal(hidden.tokenId, null);
  const phase = eventPayload(combat, { type: NELTEMPO_EVENTS.PHASE_STARTED, round: 1, phase: "enemy", roster: ["h", "a"] });
  assert.deepEqual(phase.combatantIds, ["a"]);
  assert.equal(phase.ownedByViewer, true);
});
await scenario("tracking fires Foundry hooks once per change, primed silently", () => {
  resetCombatEventsForTests();
  hookCalls.length = 0;
  const combat = fakeCombat("c2", state("initiative", 1), [ownCombatant]);
  primeCombatEvents(combat);
  trackCombatEvents(combat);
  assert.equal(hookCalls.length, 0, "no change, no hooks");
  combat.state = state("vanguard", 1, { roster: ["a"] });
  trackCombatEvents(combat);
  assert.deepEqual(hookCalls.map((c) => c.name), [NELTEMPO_EVENTS.PHASE_STARTED]);
  assert.equal(hookCalls[0].payload.ownedByViewer, true);
  trackCombatEvents(combat, { deleted: true });
  assert.equal(hookCalls.at(-1).name, NELTEMPO_EVENTS.COMBAT_ENDED);
});
await scenario("hooks are wired on every client in main.js", () => {
  const main = read("scripts/main.js");
  assert.match(main, /Hooks\.on\("updateCombat", \(combat\) => trackCombatEvents\(combat\)\)/);
  assert.match(main, /trackCombatEvents\(combat, \{ deleted: true \}\)/);
  assert.match(main, /for \(const combat of game\.combats \?\? \[\]\) primeCombatEvents\(combat\);/);
  assert.match(main, /registerPhaseBanners\(\);/);
  assert.match(main, /registerTurnCue\(\);/);
  assert.match(main, /"updateActor",/);
});

// --- Banners --------------------------------------------------------------
await scenario("banner text per phase; unknown phases get none", () => {
  assert.deepEqual(bannerContent({ phase: "enemy", round: 3 }), { phase: "enemy", title: "Enemy Phase", caption: "Round 3" });
  assert.equal(bannerContent({ phase: "vanguard", round: 1 }).title, "Vanguard");
  assert.equal(bannerContent({ phase: "bogus", round: 1 }), null);
  const html = bannerHTML(bannerContent({ phase: "rearguard", round: 2 }));
  assert.match(html, /class="ndi-banner-band is-rearguard"/);
  assert.match(html, /Rearguard/);
  assert.ok(BANNER_SETTLE_MS > 0 && BANNER_SETTLE_MS < 500, "short settle so skipped phases don't flash");
});

// --- Your turn cue ---------------------------------------------------------
const owner = (owns) => ({ testUserPermission: () => owns });
const pc = { id: "a", actor: owner(true) };
const vanguardOpen = { phase: "vanguard", lifecycle: lifecycle(["a", "b"]) };
await scenario("glows for a player's own combatant while their phase is open", () => {
  assert.equal(shouldGlowYourTurn(pc, vanguardOpen, { user: { isGM: false }, mode: TURN_CUES.GLOW }), true);
  assert.equal(shouldGlowYourTurn(pc, vanguardOpen, { user: { isGM: false }, mode: TURN_CUES.GLOW_SOUND }), true);
});
await scenario("no glow for the GM, when off, for others, outside the phase, or once done", () => {
  const player = { isGM: false };
  assert.equal(shouldGlowYourTurn(pc, vanguardOpen, { user: { isGM: true }, mode: TURN_CUES.GLOW }), false);
  assert.equal(shouldGlowYourTurn(pc, vanguardOpen, { user: player, mode: TURN_CUES.OFF }), false);
  assert.equal(shouldGlowYourTurn({ id: "a", actor: owner(false) }, vanguardOpen, { user: player, mode: TURN_CUES.GLOW }), false);
  assert.equal(shouldGlowYourTurn(pc, { phase: "enemy", lifecycle: lifecycle(["x"]) }, { user: player, mode: TURN_CUES.GLOW }), false);
  assert.equal(shouldGlowYourTurn(pc, { phase: "initiative", lifecycle: null }, { user: player, mode: TURN_CUES.GLOW }), false);
  assert.equal(shouldGlowYourTurn(pc, { phase: "vanguard", lifecycle: lifecycle(["a"], ["a"]) }, { user: player, mode: TURN_CUES.GLOW }), false);
  assert.equal(shouldGlowYourTurn(pc, { phase: "vanguard", lifecycle: lifecycle(["a"], [], { status: "starting" }) }, { user: player, mode: TURN_CUES.GLOW }), false);
});
await scenario("the cue sound is a core Foundry file", () => {
  assert.match(TURN_CUE_SOUND, /^sounds\/combat\/.+\.ogg$/);
});

// --- Portrait status --------------------------------------------------------
const hp = (value, max, temp = 0) => ({ system: { attributes: { hp: { value, max, temp } } } });
const partyCombatant = (actor) => ({ id: "p", actor: { ...actor, hasPlayerOwner: true, system: { ...actor.system, details: { alliance: "party" } } } });
const enemyCombatant = (actor) => ({ id: "e", actor: { ...actor, system: { ...actor.system, details: { alliance: "opposition" } } } });

await scenario("health tiers", () => {
  const { healthTier } = portraitStatus;
  assert.equal(healthTier(1), "unhurt");
  assert.equal(healthTier(0.8), "hurt");
  assert.equal(healthTier(0.5), "bloodied");
  assert.equal(healthTier(0.25), "critical");
  assert.equal(healthTier(0), "down");
  assert.equal(healthTier(Number.NaN), null);
});
await scenario("players see party health exactly", () => {
  const view = portraitStatus.healthView(partyCombatant(hp(12, 40, 5)), { isGM: false, enemyMode: ENEMY_HEALTH_MODES.HIDDEN });
  assert.deepEqual(view, { mode: "exact", ratio: 0.3, tier: "bloodied", value: 12, max: 40, temp: 5 });
});
await scenario("players see enemies per the setting; the bar snaps to the tier", () => {
  const enemy = enemyCombatant(hp(31, 40));
  assert.deepEqual(portraitStatus.healthView(enemy, { isGM: false, enemyMode: ENEMY_HEALTH_MODES.VAGUE }), { mode: "vague", ratio: 0.75, tier: "hurt" });
  assert.equal(portraitStatus.healthView(enemy, { isGM: false, enemyMode: ENEMY_HEALTH_MODES.HIDDEN }), null);
  assert.equal(portraitStatus.healthView(enemy, { isGM: false, enemyMode: ENEMY_HEALTH_MODES.EXACT }).value, 31);
  assert.equal(portraitStatus.healthView(enemy, { isGM: true, enemyMode: ENEMY_HEALTH_MODES.HIDDEN }).mode, "exact");
});
await scenario("vague bars never print hit points", () => {
  const html = portraitStatus.healthBarHTML(portraitStatus.healthView(enemyCombatant(hp(9, 40)), { isGM: false, enemyMode: ENEMY_HEALTH_MODES.VAGUE }));
  assert.match(html, /is-critical is-vague/);
  assert.match(html, /title="Critical"/);
  assert.doesNotMatch(html, /\b9\b|\b40\b/);
});
await scenario("actors without hit points show no bar", () => {
  assert.equal(portraitStatus.healthView({ actor: { system: {} } }, { isGM: true }), null);
  assert.equal(portraitStatus.healthView({ actor: hp(5, 0).system ? hp(5, 0) : null }, { isGM: true }), null);
});
await scenario("conditions: valued ones show their number; overflow collapses to +N", () => {
  const actor = {
    conditions: {
      active: [
        { name: "Frightened", img: "f.webp", value: 2 },
        { name: "Off-Guard", img: "o.webp", value: null },
        { name: "Slowed", img: "s.webp", value: 1 },
        { name: "Sickened", img: "k.webp", value: 1 },
        { name: "Prone", img: "p.webp" },
        { name: "No Icon" },
      ],
    },
  };
  const list = portraitStatus.readConditions(actor);
  assert.equal(list.length, 5, "entries without an icon are skipped");
  const html = portraitStatus.conditionIconsHTML(list);
  assert.match(html, /title="Frightened 2"/);
  assert.match(html, /<b>2<\/b>/);
  assert.match(html, /class="ndi-condition is-more" title="Prone">\+1</);
  assert.equal(portraitStatus.conditionIconsHTML([]), "");
});
await scenario("reaction pip: button for owner/GM, marker for others", () => {
  const used = { reactionsUsed: { a: true } };
  const button = portraitStatus.reactionPipHTML({ id: "a" }, used, { canToggle: true });
  assert.match(button, /<button[^>]*data-action="toggle-reaction"[^>]*aria-pressed="true"/);
  assert.match(button, /is-used/);
  const marker = portraitStatus.reactionPipHTML({ id: "b" }, used, { canToggle: false });
  assert.match(marker, /^<span class="ndi-reaction-pip"/);
  assert.doesNotMatch(marker, /data-action/);
});
await scenario("reactions come back when the phase opens; state keeps the marks", () => {
  assert.deepEqual(withReactionsRestored({ a: true, b: true, c: true }, ["a", "c"]), { b: true });
  assert.deepEqual(withReactionsRestored(undefined, ["a"]), {});
  const normalized = normalizeState({ enabled: true, reactionsUsed: { a: true, gone: true, b: false } }, { combatantIds: ["a", "b"] });
  assert.deepEqual(normalized.reactionsUsed, { a: true });
  const controller = read("scripts/controller.js");
  assert.match(controller, /next\.reactionsUsed = withReactionsRestored\(next\.reactionsUsed, roster\);/);
  assert.match(controller, /case REQUESTS\.REACTION_TOGGLE:/);
  assert.match(controller, /async function toggleReaction[\s\S]{0,300}userCanOwnCombatant\(requestUser, combatant\)/);
  assert.equal(REQUESTS.REACTION_TOGGLE, "reaction-toggle");
});

// --- Settings ----------------------------------------------------------------
await scenario("settings are registered with sensible scopes and defaults", () => {
  const main = read("scripts/main.js");
  const block = (key) => main.slice(main.indexOf(`SETTINGS.${key},`), main.indexOf(`SETTINGS.${key},`) + 900);
  assert.match(block("PHASE_BANNERS"), /scope: "client"[\s\S]*default: true/);
  assert.match(block("TURN_CUE"), /scope: "client"[\s\S]*default: TURN_CUES\.GLOW_SOUND/);
  assert.match(block("PORTRAIT_STATUS"), /scope: "world"[\s\S]*default: true/);
  assert.match(block("ENEMY_HEALTH"), /scope: "world"[\s\S]*default: ENEMY_HEALTH_MODES\.VAGUE/);
  assert.equal(SETTINGS.ENEMY_HEALTH, "enemyHealthForPlayers");
  settings.set(SETTINGS.ENEMY_HEALTH, "nonsense");
  assert.equal(portraitStatus.enemyHealthMode(), ENEMY_HEALTH_MODES.VAGUE);
});

console.log(`NelTempo E33-feel feature tests passed (${scenarios} scenarios).`);
