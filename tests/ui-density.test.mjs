import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MODULE_ID,
  PHASE_BAR_LAYOUTS,
  SETTINGS,
  MIN_CONTROL_HIT_PX,
} from "../scripts/constants.js";
import {
  clampPhaseBarScalePercent,
  columnBlock,
  clampPortraitScalePercent,
  isTextEntryTarget,
  migrateLegacyInterfaceScale,
  resolvePhaseBarLayout,
  sidebarLimit,
  sidebarMiddle,
} from "../scripts/presentation.js";
import { readUiSource } from "./ui-source.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const moduleJson = JSON.parse(readFileSync(join(root, "module.json"), "utf8"));
assert.equal(moduleJson.version, "0.7.4");
assert.equal(moduleJson.id, "nel-dynamic-initiative");
assert.equal(moduleJson.title, "NelTempo");
assert.equal(
  moduleJson.download,
  "https://github.com/nelthegm/NelTempo/releases/download/v0.7.0-rc1/dynamic-initiative.zip",
);

assert.equal(SETTINGS.PORTRAIT_SCALE, "portraitScale");
assert.equal(SETTINGS.PHASE_BAR_SCALE, "phaseBarScale");
assert.equal(SETTINGS.PHASE_BAR_LAYOUT, "phaseBarLayout");
assert.equal(SETTINGS.INTERFACE_SCALE, "interfaceScale");
assert.equal(MIN_CONTROL_HIT_PX, 32);

// The side bar keeps clear of NelChat's panel.
const sideBox = { left: 98, right: 460, height: 218 };
const chatAt = (left, top) => ({ left, top, right: left + 420, bottom: top + 270, width: 420 });
assert.equal(sidebarMiddle(sideBox, undefined, 768), null, "no chat: the middle");
assert.equal(sidebarMiddle(sideBox, { left: 0, top: 0, right: 0, bottom: 0, width: 0 }, 768), null, "hidden chat: the middle");
assert.equal(sidebarMiddle(sideBox, chatAt(900, 312), 768), null, "chat beside it: the middle");
assert.equal(sidebarMiddle(sideBox, chatAt(24, 600), 768), null, "chat well below: the middle");
assert.equal(sidebarMiddle(sideBox, chatAt(24, 312), 768), 195, "moves up above the chat");
assert.equal(sidebarMiddle(sideBox, chatAt(24, 60), 768), 447, "moves below a chat at the top");
assert.equal(sidebarMiddle({ ...sideBox, height: 500 }, chatAt(24, 312), 768), 306, "no room at all: as high as it goes");
// A list too long for the space beside the panel gets shorter.
assert.equal(sidebarLimit(sideBox, undefined, 768), null, "no chat: no limit");
assert.equal(sidebarLimit(sideBox, chatAt(24, 312), 768), null, "fits above: no limit");
assert.equal(sidebarLimit({ ...sideBox, height: 400 }, chatAt(24, 312), 768), 248, "too long: the space above the chat");
assert.equal(sidebarLimit({ ...sideBox, height: 500 }, chatAt(24, 60), 768), 422, "or the space below it");
assert.equal(sidebarLimit({ ...sideBox, height: 700 }, chatAt(900, 312), 768), null, "chat beside it: no limit");
assert.equal(sidebarLimit({ ...sideBox, height: 700 }, chatAt(24, 200), 600), null, "too little room either way: no limit");
assert.equal(sidebarMiddle({ ...sideBox, height: 248 }, chatAt(24, 312), 768), 180, "the shortened list fits above");

// In a compact layout the player list counts as well, as one block with a chat header just above it.
const rect = (left, top, right, bottom) => ({ left, top, right, bottom, width: right - left, height: bottom - top });
const players = rect(16, 670, 216, 752);
const header = rect(24, 624, 204, 662);
assert.deepEqual(columnBlock(sideBox, header, players), rect(16, 624, 216, 752));
assert.equal(columnBlock(sideBox, undefined, players), players);
assert.equal(columnBlock(sideBox, header, undefined), header);
assert.equal(columnBlock(sideBox, undefined, undefined), undefined);
assert.equal(columnBlock({ left: 300, right: 500 }, header, players), undefined, "both beside it");
const open = chatAt(24, 298);
assert.equal(columnBlock(sideBox, open, players), open, "an open panel far above the player list stands alone");
assert.equal(sidebarLimit({ ...sideBox, height: 700 }, columnBlock(sideBox, header, players), 768), 560, "a long list ends above both");

assert.equal(clampPortraitScalePercent(50), 50);
assert.equal(clampPortraitScalePercent(100), 100);
assert.equal(clampPortraitScalePercent(73), 75);
assert.equal(clampPhaseBarScalePercent(50), 60);
assert.equal(clampPhaseBarScalePercent(85), 90);
assert.equal(clampPhaseBarScalePercent(100), 100);

assert.equal(resolvePhaseBarLayout(PHASE_BAR_LAYOUTS.FULL, 80, 800), PHASE_BAR_LAYOUTS.FULL);
assert.equal(resolvePhaseBarLayout(PHASE_BAR_LAYOUTS.COMPACT, 100, 2000), PHASE_BAR_LAYOUTS.COMPACT);
assert.equal(resolvePhaseBarLayout(PHASE_BAR_LAYOUTS.AUTO, 90, 2000), PHASE_BAR_LAYOUTS.COMPACT);
assert.equal(resolvePhaseBarLayout(PHASE_BAR_LAYOUTS.AUTO, 100, 1100), PHASE_BAR_LAYOUTS.COMPACT);
assert.equal(resolvePhaseBarLayout(PHASE_BAR_LAYOUTS.AUTO, 100, 1600), PHASE_BAR_LAYOUTS.FULL);

const store = {
  [SETTINGS.INTERFACE_SCALE]: 70,
  [SETTINGS.INTERFACE_SCALE_MIGRATED]: false,
};
const first = await migrateLegacyInterfaceScale({
  getSetting: (key) => store[key],
  setSetting: async (key, value) => {
    store[key] = value;
  },
});
assert.equal(first.migrated, true);
assert.equal(store[SETTINGS.PORTRAIT_SCALE], 70);
assert.equal(store[SETTINGS.PHASE_BAR_SCALE], 70);
assert.equal(store[SETTINGS.INTERFACE_SCALE_MIGRATED], true);
assert.equal(store[SETTINGS.INTERFACE_SCALE], 70);
const second = await migrateLegacyInterfaceScale({
  getSetting: (key) => store[key],
  setSetting: async (key, value) => {
    store[key] = value;
  },
});
assert.equal(second.migrated, false);

assert.equal(isTextEntryTarget({ tagName: "INPUT" }), true);
assert.equal(isTextEntryTarget({ tagName: "TEXTAREA" }), true);
assert.equal(isTextEntryTarget({ tagName: "SELECT" }), true);
assert.equal(isTextEntryTarget({ tagName: "DIV", isContentEditable: true }), true);
assert.equal(isTextEntryTarget({ tagName: "BUTTON" }), false);
assert.equal(isTextEntryTarget(null), false);

const mainSrc = readFileSync(join(root, "scripts/main.js"), "utf8");
assert.match(mainSrc, /PORTRAIT_SCALE/);
assert.match(mainSrc, /PHASE_BAR_SCALE/);
assert.match(mainSrc, /PHASE_BAR_LAYOUT/);
assert.match(mainSrc, /INTERFACE_SCALE_MIGRATED/);
assert.match(mainSrc, /config:\s*false/);
assert.match(mainSrc, /keybindings\.register/);
assert.match(mainSrc, /endCurrentTurn/);
assert.match(mainSrc, /migrateLegacyInterfaceScale/);
assert.match(mainSrc, /scope:\s*"client"/);

const uiSrc = readUiSource(root);
assert.match(uiSrc, /contextmenu/);
assert.match(uiSrc, /openPlacementEditor/);
assert.match(uiSrc, /toggle-overflow/);
assert.match(uiSrc, /ndi-overflow-menu/);
assert.match(uiSrc, /gmCompactControlsHTML/);
assert.match(uiSrc, /playerCompactControlsHTML/);
assert.match(uiSrc, /endCurrentTurnFromKeybinding/);
assert.match(uiSrc, /eligibleOwnedEndTurnCombatants/);
assert.match(uiSrc, /confirmEndCombat/);
assert.match(uiSrc, /REQUESTS\.END_TURN/);
assert.equal(uiSrc.includes("root.style.zoom"), false);
assert.match(uiSrc, /--ndi-portrait-scale/);
assert.match(uiSrc, /--ndi-phase-bar-scale/);
assert.match(uiSrc, /ActivateAndEditTip/);
assert.match(uiSrc, /addEventListener\("contextmenu"/);
assert.match(uiSrc, /if \(!game\.user\.isGM\) return/);

const css = readFileSync(join(root, "styles/dynamic-initiative.css"), "utf8");
assert.match(css, /--ndi-portrait-scale/);
assert.match(css, /min-height:\s*32px/);
assert.match(css, /min-width:\s*32px/);
assert.match(css, /\.ndi-overflow-menu/);
assert.match(css, /\.ndi-bottom-bar\.is-compact/);
assert.equal(/#ndi-dock\s*\{[^}]*zoom\s*:/s.test(css), false);
assert.equal(/transform:\s*scale\(var\(--ndi-portrait-scale/s.test(css), false);

const lang = JSON.parse(readFileSync(join(root, "lang/en.json"), "utf8"));
for (const key of [
  "NDI.Setting.PortraitScale.Name",
  "NDI.Setting.PhaseBarScale.Name",
  "NDI.Setting.PhaseBarLayout.Name",
  "NDI.Setting.PhaseBarLayout.Auto",
  "NDI.Portrait.ActivateAndEditTip",
  "NDI.Keybinding.EndCurrentTurn.Name",
  "NDI.Control.MoreActions",
]) {
  assert.ok(lang[key], `missing ${key}`);
}

const packSrc = readFileSync(join(root, "scripts/pack.mjs"), "utf8");
assert.match(packSrc, /presentation\.js/);

const authoritySrc = readFileSync(join(root, "tests/authority.test.mjs"), "utf8");
assert.match(authoritySrc, /socketPayload/);
assert.match(authoritySrc, /isGmEntryRequest/);

console.log("ui-density.test.mjs: ok");
