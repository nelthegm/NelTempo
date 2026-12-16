/**
 * 1.0 hardening: per-device layout override, readable undo labels, dock
 * fitting to the free map area, UI module split, support metadata.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { UI_FILES, readUiSource } from "./ui-source.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
let scenarios = 0;
const scenario = (name, fn) => {
  try {
    fn();
    scenarios += 1;
  } catch (error) {
    error.message = `${name}: ${error.message}`;
    throw error;
  }
};

const { resolveDockLayout, canvasFreeArea, fitToCanvasArea } = await import("../scripts/ui-shared.js");
const { readableHistoryLabel } = await import("../scripts/controller.js");
const { DOCK_LAYOUTS, SETTINGS } = await import("../scripts/constants.js");

// --- Per-device layout override -------------------------------------------
scenario("device choice wins over the world default", () => {
  assert.equal(resolveDockLayout(DOCK_LAYOUTS.SIDEBAR, DOCK_LAYOUTS.CAROUSEL), DOCK_LAYOUTS.SIDEBAR);
  assert.equal(resolveDockLayout(DOCK_LAYOUTS.CAROUSEL, DOCK_LAYOUTS.SIDEBAR), DOCK_LAYOUTS.CAROUSEL);
});
scenario("'world' (and junk) falls back to the GM's default", () => {
  assert.equal(resolveDockLayout("world", DOCK_LAYOUTS.SIDEBAR), DOCK_LAYOUTS.SIDEBAR);
  assert.equal(resolveDockLayout(null, DOCK_LAYOUTS.SIDEBAR), DOCK_LAYOUTS.SIDEBAR);
  assert.equal(resolveDockLayout("banana", DOCK_LAYOUTS.CAROUSEL), DOCK_LAYOUTS.CAROUSEL);
});
scenario("nothing valid anywhere means Carousel", () => {
  assert.equal(resolveDockLayout(undefined, undefined), DOCK_LAYOUTS.CAROUSEL);
  assert.equal(resolveDockLayout("world", "nope"), DOCK_LAYOUTS.CAROUSEL);
});
scenario("client setting is registered per device, defaulting to the world choice", () => {
  const main = read("scripts/main.js");
  const block = main.slice(main.indexOf("SETTINGS.DOCK_LAYOUT_CLIENT"), main.indexOf("SETTINGS.DOCK_LAYOUT_CLIENT") + 700);
  assert.match(block, /scope:\s*"client"/);
  assert.match(block, /default:\s*"world"/);
  assert.match(block, /onChange:\s*remountDock/);
  assert.equal(SETTINGS.DOCK_LAYOUT_CLIENT, "dockLayoutClient");
  const lang = JSON.parse(read("lang/en.json"));
  for (const key of ["NDI.Setting.DockLayoutClient.Name", "NDI.Setting.DockLayoutClient.Hint", "NDI.Setting.DockLayoutClient.World"]) {
    assert.equal(typeof lang[key], "string", key);
  }
});

// --- Undo notice shows names, not ids --------------------------------------
const combat = {
  combatants: new Map([
    ["nCuIFC3sYalOqRMW", { id: "nCuIFC3sYalOqRMW", name: "Valeros", token: { name: "Valeros" }, actor: null }],
  ]),
};
combat.combatants.get = Map.prototype.get.bind(combat.combatants);
scenario("combatant ids in a history label become names", () => {
  assert.equal(readableHistoryLabel(combat, "Delay nCuIFC3sYalOqRMW to rearguard"), "Delay Valeros to rearguard");
});
scenario("unknown ids and plain labels are left alone", () => {
  assert.equal(readableHistoryLabel(combat, "Place AAAAAAAAAAAAAAAA → vanguard"), "Place AAAAAAAAAAAAAAAA → vanguard");
  assert.equal(readableHistoryLabel(combat, "Prompt initiative"), "Prompt initiative");
  assert.equal(readableHistoryLabel(combat, undefined), "");
});
scenario("only the displayed label changes; stored labels keep ids", () => {
  const controller = read("scripts/controller.js");
  assert.match(controller, /localize\("NDI\.Notify\.Undid", \{ label: readableHistoryLabel\(combat, undone\.label\) \}\)/);
  assert.match(controller, /withHistory\(liveState, `Delay \$\{combatant\.id\} to rearguard`\)/);
});

// --- Dock fits the free map area -------------------------------------------
function fakeDom({ width, controls, sidebar }) {
  const rect = (r) => (r ? { getBoundingClientRect: () => ({ ...r, width: r.right - r.left }) } : null);
  globalThis.window = { innerWidth: width };
  globalThis.document = { getElementById: (id) => ({ "scene-controls": rect(controls), sidebar: rect(sidebar) })[id] ?? null };
}
scenario("free area runs from the scene controls to Foundry's sidebar", () => {
  fakeDom({ width: 1024, controls: { left: 8, right: 64 }, sidebar: { left: 676, right: 1024 } });
  assert.deepEqual(canvasFreeArea(), { left: 64, right: 676, width: 612, center: 370 });
});
scenario("collapsed or missing UI widens the free area", () => {
  fakeDom({ width: 1600, controls: null, sidebar: { left: 1552, right: 1600 } });
  assert.deepEqual(canvasFreeArea(), { left: 0, right: 1552, width: 1552, center: 776 });
  fakeDom({ width: 1600, controls: null, sidebar: null });
  assert.equal(canvasFreeArea().width, 1600);
});
scenario("a sidebar on the wrong side (or controls past a third) is ignored", () => {
  fakeDom({ width: 1200, controls: { left: 500, right: 560 }, sidebar: { left: 100, right: 400 } });
  assert.deepEqual(canvasFreeArea(), { left: 0, right: 1200, width: 1200, center: 600 });
});
scenario("fitting writes the CSS variables once, then nothing while unchanged", () => {
  fakeDom({ width: 1024, controls: { left: 8, right: 64 }, sidebar: { left: 676, right: 1024 } });
  const props = new Map();
  let writes = 0;
  const el = { style: { getPropertyValue: (n) => props.get(n) ?? "", setProperty: (n, v) => { writes += 1; props.set(n, v); } } };
  fitToCanvasArea(el);
  assert.equal(props.get("--ndi-free-center"), "370px");
  assert.equal(props.get("--ndi-free-width"), "612px");
  assert.equal(writes, 2);
  fitToCanvasArea(el);
  assert.equal(writes, 2, "no writes on an unchanged layout");
  fitToCanvasArea(null);
});
scenario("dock CSS sizes and centres from the free area; refits on resize and sidebar collapse", () => {
  const css = read("styles/dynamic-initiative.css");
  assert.match(css, /--ndi-fit-width: calc\(var\(--ndi-free-width/);
  assert.match(css, /left: var\(--ndi-free-center, 50%\)/);
  assert.doesNotMatch(css, /calc\(100vw - 360px\)/, "no stale whole-window widths");
  assert.match(css, /grid-template-columns: fit-content\(40%\) minmax\(0, 1fr\) fit-content\(40%\)/);
  const ui = read("scripts/ui.js");
  assert.match(ui, /window\.addEventListener\("resize", refit\)/);
  assert.match(ui, /Hooks\.on\("collapseSidebar", refit\)/);
  assert.match(ui, /fitToCanvasArea\(root\);/);
});

// --- ui.js split ------------------------------------------------------------
scenario("every UI module exists, is packaged and is validated", () => {
  const pack = read("scripts/pack.mjs");
  const validate = read("tests/package-validate.test.mjs");
  for (const file of UI_FILES) {
    assert.ok(existsSync(join(root, file)), file);
    assert.ok(pack.includes(`"${file}"`), `pack.mjs ships ${file}`);
    assert.ok(validate.includes(`"${file}"`), `package-validate checks ${file}`);
  }
});
scenario("UI modules only depend downward (shared ← views ← ui.js)", () => {
  const importsOf = (file) => [...read(file).matchAll(/from "\.\/(ui[\w-]*)\.js"/g)].map((m) => m[1]);
  assert.deepEqual(importsOf("scripts/ui-shared.js"), []);
  for (const view of ["ui-carousel", "ui-sidebar", "ui-dialogs", "ui-prompt"]) {
    assert.deepEqual([...new Set(importsOf(`scripts/${view}.js`))], ["ui-shared"], view);
  }
});
scenario("ui.js stays the public entry point main.js imports from", () => {
  const main = read("scripts/main.js");
  assert.match(main, /from "\.\/ui\.js"/);
  assert.doesNotMatch(main, /from "\.\/ui-(shared|carousel|sidebar|dialogs|prompt)\.js"/);
  const lines = readUiSource(root).split("\n").length;
  for (const file of UI_FILES) {
    const own = read(file).split("\n").length;
    assert.ok(own < 900, `${file} is ${own} lines; keep modules small`);
  }
  assert.ok(lines > 2000);
});

// --- Support metadata -------------------------------------------------------
scenario("manifest verified versions and README support policy", () => {
  const manifest = JSON.parse(read("module.json"));
  assert.equal(manifest.compatibility.verified, "14.371");
  assert.equal(manifest.compatibility.maximum, "14");
  const pf2e = manifest.relationships.systems.find((s) => s.id === "pf2e");
  assert.equal(pf2e.compatibility.verified, "8.7.2");
  const readme = read("README.md");
  assert.match(readme, /## Support policy/);
  assert.match(readme, /npm run test:e2e/);
});

console.log(`NelTempo 1.0 hardening tests passed (${scenarios} scenarios).`);
