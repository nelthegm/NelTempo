/** NelTempo — phase timing mode, auto-advance checkbox, side bar navigation. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeActivationTiming } from "../scripts/activation-timing.js";
import { SETTINGS, TIMING_MODES } from "../scripts/constants.js";
import {
  buildPhaseTimingSummary,
  findPhaseRecord,
  phaseDurationMs,
  phaseTimingSummaryHTML,
  reconcilePhaseTiming,
  stopAllPhaseTiming,
} from "../scripts/phase-timing.js";
import { readUiSource } from "./ui-source.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

let count = 0;
function scenario(name, test) {
  try {
    test();
    count += 1;
  } catch (error) {
    error.message = `${name}: ${error.message}`;
    throw error;
  }
}

const party = (id, label) => ({ id, label, side: "party" });
const enemy = (id, label) => ({ id, label, side: "enemy" });

function phase(id, kind, round, participants, { open = true, actionable = true } = {}) {
  return { id, phase: kind, round, open, actionable, participants };
}

/** Run one phase from `start` to `end` and return the records. */
function runPhase(records, current, start, end) {
  let next = reconcilePhaseTiming(records, { current, now: start }).records;
  next = reconcilePhaseTiming(next, { current: { ...current, actionable: false }, now: end }).records;
  return next;
}

scenario("phase opens → stopwatch starts", () => {
  const { records, changed } = reconcilePhaseTiming([], {
    current: phase("v1", "vanguard", 1, [party("a", "Syfa")]),
    now: 1000,
  });
  assert.equal(changed, true);
  assert.equal(records.length, 1);
  assert.equal(records[0].activeSince, 1000);
  assert.equal(records[0].participants[0].label, "Syfa");
});

scenario("phase not yet open (starting) → no record", () => {
  const { records } = reconcilePhaseTiming([], {
    current: phase("v1", "vanguard", 1, [party("a", "Syfa")], { open: false, actionable: false }),
    now: 1000,
  });
  assert.equal(records.length, 0);
});

scenario("empty phase is never timed", () => {
  const { records } = reconcilePhaseTiming([], { current: phase("e1", "enemy", 1, []), now: 1000 });
  assert.equal(records.length, 0);
});

scenario("all turns done → stopwatch stops with elapsed total", () => {
  const records = runPhase([], phase("v1", "vanguard", 1, [party("a", "Syfa")]), 1000, 61_000);
  assert.equal(records[0].activeSince, null);
  assert.equal(records[0].totalMs, 60_000);
});

scenario("reopened turn resumes the same phase and accumulates", () => {
  let records = runPhase([], phase("v1", "vanguard", 1, [party("a", "Syfa")]), 0, 10_000);
  records = runPhase(records, phase("v1", "vanguard", 1, [party("a", "Syfa")]), 20_000, 25_000);
  assert.equal(records.length, 1);
  assert.equal(records[0].totalMs, 15_000);
});

scenario("leaving the phase stops it; next phase starts its own", () => {
  let records = reconcilePhaseTiming([], { current: phase("v1", "vanguard", 1, [party("a", "A")]), now: 0 }).records;
  records = reconcilePhaseTiming(records, { current: phase("e1", "enemy", 1, [enemy("g", "Goblin")]), now: 5000 }).records;
  assert.equal(findPhaseRecord(records, "v1").totalMs, 5000);
  assert.equal(findPhaseRecord(records, "v1").activeSince, null);
  assert.equal(findPhaseRecord(records, "e1").activeSince, 5000);
});

scenario("no current lifecycle phase stops everything", () => {
  let records = reconcilePhaseTiming([], { current: phase("v1", "vanguard", 1, [party("a", "A")]), now: 0 }).records;
  records = reconcilePhaseTiming(records, { current: null, now: 3000 }).records;
  assert.equal(records[0].totalMs, 3000);
  assert.equal(records[0].activeSince, null);
});

scenario("disabled mode stops a running phase and starts nothing", () => {
  let records = reconcilePhaseTiming([], { current: phase("v1", "vanguard", 1, [party("a", "A")]), now: 0 }).records;
  records = reconcilePhaseTiming(records, { current: phase("v1", "vanguard", 1, [party("a", "A")]), enabled: false, now: 2000 }).records;
  assert.equal(records[0].activeSince, null);
  assert.equal(records[0].totalMs, 2000);
});

scenario("delayed combatant stays a participant after leaving the roster", () => {
  let records = reconcilePhaseTiming([], {
    current: phase("v1", "vanguard", 1, [party("a", "A"), party("b", "B")]),
    now: 0,
  }).records;
  records = reconcilePhaseTiming(records, { current: phase("v1", "vanguard", 1, [party("a", "A")]), now: 1000 }).records;
  assert.deepEqual(records[0].participants.map((p) => p.id), ["a", "b"]);
});

scenario("duplicate reconcile while running is a no-op", () => {
  const first = reconcilePhaseTiming([], { current: phase("v1", "vanguard", 1, [party("a", "A")]), now: 0 }).records;
  const again = reconcilePhaseTiming(first, { current: phase("v1", "vanguard", 1, [party("a", "A")]), now: 9000 });
  assert.equal(again.changed, false);
  assert.equal(again.records[0].activeSince, 0);
});

scenario("live duration includes the running segment", () => {
  const records = reconcilePhaseTiming([], { current: phase("v1", "vanguard", 1, [party("a", "A")]), now: 1000 }).records;
  assert.equal(phaseDurationMs(records[0], 4000), 3000);
});

scenario("stopAllPhaseTiming closes running phases", () => {
  const records = reconcilePhaseTiming([], { current: phase("v1", "vanguard", 1, [party("a", "A")]), now: 0 }).records;
  const stopped = stopAllPhaseTiming(records, { now: 7000 });
  assert.equal(stopped.changed, true);
  assert.equal(stopped.records[0].totalMs, 7000);
});

scenario("summary: fastest / slowest party phase, per-player, party and enemy totals", () => {
  let records = [];
  records = runPhase(records, phase("v1", "vanguard", 1, [party("a", "Syfa"), party("b", "Baelor")]), 0, 120_000);
  records = runPhase(records, phase("e1", "enemy", 1, [enemy("g", "Goblin")]), 120_000, 150_000);
  records = runPhase(records, phase("r1", "rearguard", 1, [party("c", "Professor")]), 150_000, 180_000);
  records = runPhase(records, phase("v2", "vanguard", 2, [party("a", "Syfa"), party("c", "Professor")]), 200_000, 400_000);
  records = runPhase(records, phase("e2", "enemy", 2, [enemy("g", "Goblin")]), 400_000, 450_000);

  const summary = buildPhaseTimingSummary(records);
  assert.equal(summary.fastest.id, "r1");
  assert.equal(summary.slowest.id, "v2");
  assert.equal(summary.partyPhaseCount, 3);
  assert.equal(summary.partyTotalMs, 120_000 + 30_000 + 200_000);
  assert.equal(summary.enemyPhaseCount, 2);
  assert.equal(summary.enemyTotalMs, 80_000);
  assert.equal(summary.enemyAverageMs, 40_000);
  assert.equal(summary.totalMs, 430_000);
  const byLabel = Object.fromEntries(summary.players.map((p) => [p.label, p.totalMs]));
  assert.deepEqual(byLabel, { Syfa: 320_000, Professor: 230_000, Baelor: 120_000 });
  assert.equal(summary.players.some((p) => p.label === "Goblin"), false, "enemies are not players");
});

scenario("summary HTML lists participants and escapes names", () => {
  const records = runPhase([], phase("v1", "vanguard", 3, [party("a", "<b>Syfa</b>")]), 0, 65_000);
  const html = phaseTimingSummaryHTML(records);
  assert.match(html, /Fastest party phase/);
  assert.match(html, /Vanguard · Round 3/);
  assert.match(html, /1:05/);
  assert.match(html, /&lt;b&gt;Syfa&lt;\/b&gt;/);
  assert.equal(html.includes("<b>Syfa</b>"), false);
});

scenario("summary with nothing recorded", () => {
  assert.match(phaseTimingSummaryHTML([]), /No phase timing was recorded/);
});

scenario("activation timing normalisation keeps phase records", () => {
  const records = runPhase([], phase("v1", "vanguard", 1, [party("a", "A")]), 0, 1000);
  const normalized = normalizeActivationTiming({ records: {}, phases: records, summaryPosted: false });
  assert.equal(normalized.phases.length, 1);
  assert.deepEqual(normalizeActivationTiming(null).phases, []);
});

// --- Wiring (source checks; controller needs live Foundry globals) ---
const controller = read("scripts/controller.js");
const main = read("scripts/main.js");
const ui = readUiSource(root);
const css = read("styles/dynamic-initiative.css");
const lang = JSON.parse(read("lang/en.json"));

scenario("settings registered", () => {
  assert.equal(SETTINGS.AUTO_ADVANCE_PHASES, "autoAdvancePhases");
  assert.equal(TIMING_MODES.PHASE, "phase");
  assert.match(main, /SETTINGS\.AUTO_ADVANCE_PHASES,[\s\S]*?type: Boolean/);
  assert.match(main, /SETTINGS\.TIMING_MODE,[\s\S]*?TIMING_MODES\.PHASE/);
  for (const key of ["NDI.Setting.AutoAdvancePhases.Name", "NDI.Setting.TimingMode.Name", "NDI.Setting.TimingMode.Phase"]) {
    assert.ok(lang[key], key);
  }
});

scenario("auto-advance handles empty phases and chains after manual transitions", () => {
  assert.match(controller, /export function phaseReadyForAutoAdvance/);
  assert.match(controller, /lifecycle\.status !== LIFECYCLE_STATUS\.OPEN\) return false;\s*return phaseAdvanceReady/);
  assert.match(controller, /async function transitionAndAutoAdvance/);
  assert.match(controller, /MAX_CHAINED_AUTO_ADVANCES/);
});

scenario("phase mode disables individual activations and owns phases on every write", () => {
  assert.match(controller, /activationTimingMode\(\) === TIMING_MODES\.INDIVIDUAL/);
  assert.match(controller, /const toSave = phaseTiming \? applyPhaseTiming\(combat, state\) : state;/);
  assert.match(controller, /phaseTimingSummaryHTML\(timingState\.activationTiming\.phases\)/);
});

scenario("side bar: double-click pans, lane colours", () => {
  assert.match(ui, /addEventListener\("dblclick"/);
  assert.match(ui, /panToCombatant\(combat, portrait\.dataset\.combatantId\)/);
  assert.match(css, /\.ndi-side-section\.is-enemy-section \{\s*--lane: #d2555f;/);
  assert.match(css, /\.ndi-side-section\.is-rearguard-section \{\s*--lane: #a066e8;/);
});

console.log(`NelTempo phase timing / auto-advance tests passed (${count} scenarios).`);
