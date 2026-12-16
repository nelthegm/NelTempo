/** NelTempo 1.0 must-fix: visibility, late arrivals, in-place rendering, localization. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tr } from "../scripts/i18n.js";
import { createLifecycle, LIFECYCLE_STATUS } from "../scripts/lifecycle.js";
import { PLACEMENT_METHODS, placeLateArrivals } from "../scripts/placement-editor.js";
import { createState, combatantPhase, PHASES } from "../scripts/state.js";
import {
  canUserSeeCombatant,
  canUserSeeCombatantName,
  displayCombatantName,
  displayPortraitFor,
  publicCombatantName,
} from "../scripts/utils.js";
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

// --- 1. Visibility ---------------------------------------------------------
const gm = { isGM: true };
const player = { isGM: false };
function combatant({ name = "Ogre Warrior", hidden = false, canSeeName = true, owner = false, partyOwned = false } = {}) {
  return {
    name,
    hidden,
    playersCanSeeName: canSeeName,
    token: { texture: { src: "tokens/ogre-token.webp" } },
    actor: {
      name,
      img: "portraits/ogre-portrait.webp",
      hasPlayerOwner: partyOwned,
      testUserPermission: (_user, level) => owner && level === "OWNER",
    },
  };
}

scenario("GM sees everything", () => {
  const ogre = combatant({ hidden: true, canSeeName: false });
  assert.equal(canUserSeeCombatant(ogre, gm), true);
  assert.equal(displayCombatantName(ogre, gm), "Ogre Warrior");
  assert.equal(displayPortraitFor(ogre, gm), "portraits/ogre-portrait.webp");
});

scenario("players never see a hidden combatant", () => {
  assert.equal(canUserSeeCombatant(combatant({ hidden: true }), player), false);
  assert.equal(canUserSeeCombatant(combatant({ hidden: false }), player), true);
});

scenario("owner still sees their own hidden combatant", () => {
  assert.equal(canUserSeeCombatant(combatant({ hidden: true, owner: true }), player), true);
});

scenario("unrevealed name → Unknown Creature with token art, not the actor portrait", () => {
  const ogre = combatant({ canSeeName: false });
  assert.equal(canUserSeeCombatantName(ogre, player), false);
  assert.equal(displayCombatantName(ogre, player), "Unknown Creature");
  assert.equal(displayPortraitFor(ogre, player), "tokens/ogre-token.webp");
});

scenario("revealed name shows normally", () => {
  const ogre = combatant({ canSeeName: true });
  assert.equal(displayCombatantName(ogre, player), "Ogre Warrior");
  assert.equal(displayPortraitFor(ogre, player), "portraits/ogre-portrait.webp");
});

scenario("party members' names are always shown", () => {
  assert.equal(displayCombatantName(combatant({ name: "Syfa", canSeeName: false, partyOwned: true }), player), "Syfa");
});

scenario("public chat names are masked", () => {
  assert.equal(publicCombatantName(combatant({ hidden: true })), "Hidden Combatant");
  assert.equal(publicCombatantName(combatant({ canSeeName: false })), "Unknown Creature");
  assert.equal(publicCombatantName(combatant()), "Ogre Warrior");
});

scenario("UI renders names, portraits and lists through the visibility helpers", () => {
  const ui = readUiSource(root);
  assert.match(ui, /displayCombatantName as combatantName/);
  assert.match(ui, /displayPortraitFor as portraitFor/);
  assert.match(ui, /function visibleCombatants\(combat\)[\s\S]*?canUserSeeCombatant/);
  assert.match(ui, /const combatants = visibleCombatants\(combat\)\.filter/);
  assert.match(ui, /const visible = visibleCombatants\(combat\);[\s\S]*?for \(const combatant of visible\)/);
  assert.equal(ui.includes("[...combat.combatants].map((c) => c.id)"), false, "progress counts use visible ids");
  const controller = read("scripts/controller.js");
  assert.match(controller, /function safeActivationLabel[\s\S]*?publicCombatantName/);
  assert.match(controller, /public: combatant\?\.hidden \? null/);
});

// --- 2. Late arrivals ------------------------------------------------------
function actingState(phase, roster, status = LIFECYCLE_STATUS.OPEN) {
  const state = createState();
  state.enabled = true;
  state.round = 2;
  state.phase = phase;
  state.lifecycle = createLifecycle({ phase, round: 2, roster });
  state.lifecycle.status = status;
  return state;
}

scenario("unrolled party member in Vanguard → Rearguard this round", () => {
  const state = actingState(PHASES.VANGUARD, ["a"]);
  const result = placeLateArrivals(state, [{ id: "late", side: "party", available: true }]);
  assert.deepEqual(result.placed, ["late"]);
  assert.deepEqual(result.joined, []);
  assert.equal(combatantPhase(result.state, "late", "party"), PHASES.REARGUARD);
  assert.equal(result.state.placements.late.method, PLACEMENT_METHODS.LATE_JOIN);
  assert.equal(result.state.results.late.total, null, "no roll is invented");
});

scenario("late party member during an open Rearguard joins it", () => {
  const state = actingState(PHASES.REARGUARD, ["a"]);
  const result = placeLateArrivals(state, [{ id: "late", side: "party", available: true }]);
  assert.deepEqual(result.joined, ["late"]);
  assert.ok(result.state.lifecycle.roster.includes("late"));
});

scenario("reinforcement during the Enemy phase joins it and reopens a finished phase", () => {
  const state = actingState(PHASES.ENEMY, ["g1"], LIFECYCLE_STATUS.COMPLETE);
  const result = placeLateArrivals(state, [{ id: "g2", side: "enemy", available: true }]);
  assert.deepEqual(result.joined, ["g2"]);
  assert.equal(result.state.lifecycle.status, LIFECYCLE_STATUS.OPEN);
});

scenario("hidden reinforcement does not hold up the open phase", () => {
  const state = actingState(PHASES.ENEMY, ["g1"]);
  const result = placeLateArrivals(state, [{ id: "ambusher", side: "enemy", available: true, hidden: true }]);
  assert.deepEqual(result.joined, []);
});

scenario("enemy added during Vanguard waits for the Enemy phase", () => {
  const state = actingState(PHASES.VANGUARD, ["a"]);
  const result = placeLateArrivals(state, [{ id: "g2", side: "enemy", available: true }]);
  assert.deepEqual(result.joined, []);
  assert.deepEqual(result.placed, []);
});

scenario("already-placed, rostered or unavailable combatants are left alone", () => {
  const state = actingState(PHASES.REARGUARD, ["a"]);
  state.results.a = { total: 8, phase: PHASES.REARGUARD, round: 2 };
  const result = placeLateArrivals(state, [
    { id: "a", side: "party", available: true },
    { id: "dead", side: "party", available: false },
  ]);
  assert.deepEqual(result.placed, []);
  assert.deepEqual(result.joined, []);
});

scenario("nothing happens during Initiative", () => {
  const state = createState();
  state.phase = PHASES.INITIATIVE;
  const result = placeLateArrivals(state, [{ id: "late", side: "party", available: true }]);
  assert.deepEqual(result.placed, []);
});

scenario("controller wires late arrivals on create, reload and phase entry", () => {
  const controller = read("scripts/controller.js");
  const main = read("scripts/main.js");
  assert.match(controller, /export async function reconcileLateArrivals/);
  assert.match(controller, /async function enterLifecyclePhase[\s\S]{0,400}placeLateArrivals/);
  assert.match(main, /Hooks\.on\("createCombatant"[\s\S]*?reconcileLateArrivals/);
  assert.match(main, /reconcileLateArrivals\(getCombat\(\), \{ reason: "late-arrival-ready" \}\)/);
});

// --- 3. In-place rendering -------------------------------------------------
scenario("dock and side bar are patched in place, not rebuilt", () => {
  const ui = readUiSource(root);
  const patch = read("scripts/dom-patch.js");
  assert.match(ui, /export function renderDock\(options = null\)/);
  assert.match(ui, /patchInnerHTML\(root, sidebarInnerHTML/);
  assert.match(ui, /patchInnerHTML\(\s*root,\s*mode === "stage"/);
  assert.match(ui, /root\.__ndiSetContext\(combat, state\)/);
  assert.match(patch, /if \(root\.__ndiHTML === html\) return false;/);
  assert.match(patch, /combatantId && node\.nodeName === "ARTICLE"/, "cards are keyed by combatant");
  assert.equal(ui.includes("onerror="), false, "broken portraits use the cached fallback, not inline onerror");
  assert.match(read("scripts/main.js"), /onChange: remountDock/);
});

// --- 4. Localization -------------------------------------------------------
scenario("tr() falls back to English with placeholders when Foundry is absent", () => {
  assert.equal(tr("NDI.Missing", "{n} phases", { n: 3 }), "3 phases");
});

scenario("every NDI key used in scripts exists in en.json", () => {
  const lang = JSON.parse(read("lang/en.json"));
  const missing = new Set();
  const pattern = /\b(?:t|localize|tr|notify\("\w+",\s*localize|game\.i18n\.(?:localize|format))\(\s*"(NDI\.[A-Za-z0-9.]+)"/g;
  for (const file of readdirSync(join(root, "scripts")).filter((name) => name.endsWith(".js"))) {
    for (const match of read(`scripts/${file}`).matchAll(pattern)) {
      if (!match[1].endsWith(".") && !(match[1] in lang)) missing.add(`${file}: ${match[1]}`);
    }
  }
  assert.deepEqual([...missing], []);
});

scenario("settings and dialogs no longer hard-code English", () => {
  const main = read("scripts/main.js");
  // Settings shown in the menu (those with a hint) use translation keys.
  assert.equal(/name: "[A-Z][a-z]+[^"]*",\s*hint:/.test(main), false, "setting names are translation keys");
  assert.equal(/hint: "[A-Z][a-z]+ /.test(main), false, "setting hints are translation keys");
  const ui = readUiSource(root);
  for (const literal of ["Initiative Check</header>", ">Roll Initiative<", ">Later<", '"Awaiting roll"', '"Active turn"', "No eligible combatants", '["acrobatics", "Acrobatics"]']) {
    assert.equal(ui.includes(literal), false, literal);
  }
});

console.log(`NelTempo 1.0 must-fix tests passed (${count} scenarios).`);
