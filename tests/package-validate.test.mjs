import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// JavaScript syntax check via node --check
for (const file of [
  "scripts/main.js",
  "scripts/controller.js",
  "scripts/confirmation.js",
  "scripts/state.js",
  "scripts/utils.js",
  "scripts/ui.js",
  "scripts/initiative.js",
  "scripts/initiative-lane.js",
  "scripts/shields.js",
  "scripts/constants.js",
  "scripts/lifecycle.js",
  "scripts/lifecycle-hooks.js",
  "scripts/pf2e-lifecycle-adapter.js",
  "scripts/pf2e-condition-adapter.js",
  "scripts/timing.js",
  "scripts/timing-service.js",
  "scripts/placement-editor.js",
  "scripts/portrait-activation.js",
  "scripts/countdown.js",
  "scripts/presentation.js",
  "scripts/gm-chat.js",
  "scripts/source-linked-timing.js",
  "scripts/source-linked-timing-service.js",
  "scripts/activation-timing.js",
  "scripts/phase-timing.js",
  "scripts/dom-patch.js",
  "scripts/i18n.js",
  "scripts/events.js",
  "scripts/banners.js",
  "scripts/turn-cue.js",
  "scripts/portrait-status.js",
  "scripts/groups.js",
  "scripts/groups-combat.js",
  "scripts/ui-shared.js",
  "scripts/ui-carousel.js",
  "scripts/ui-sidebar.js",
  "scripts/ui-dialogs.js",
  "scripts/ui-prompt.js",
]) {
  execFileSync(process.execPath, ["--check", join(root, file)], { stdio: "pipe" });
}

// Import graph resolves (pure modules)
await import("../scripts/constants.js");
await import("../scripts/state.js");
// utils imports state + constants; works without Foundry globals for pure exports
await import("../scripts/utils.js");

// ZIP validation when dist package exists
const zipPath = join(root, "dist", "dynamic-initiative.zip");
if (existsSync(zipPath)) {
  let listed = "";
  // GNU tar (e.g. Git Bash's) reads "C:\\..." as a remote host and can't list
  // zips. On Windows use the system bsdtar, which can; capture stderr so a
  // failed attempt never prints noise before the PowerShell fallback.
  const quiet = { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] };
  const tarBinary = process.platform === "win32"
    ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
    : "tar";
  try {
    listed = execFileSync(tarBinary, ["-tf", zipPath], quiet);
  } catch (_error) {
    // Older Windows without bsdtar: PowerShell's zip reader.
    listed = execFileSync(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        `Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::OpenRead('${zipPath.replace(/'/g, "''")}').Entries | ForEach-Object { $_.FullName }`,
      ],
      quiet,
    );
  }
  const entries = listed
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/\\/g, "/"))
    .filter(Boolean);

  assert.ok(
    entries.some((entry) => entry === "module.json" || entry.endsWith("/module.json") === false && entry === "module.json"),
    "ZIP must contain module.json at archive root",
  );
  assert.ok(entries.includes("module.json"), `module.json at ZIP root, got: ${entries.slice(0, 20).join(", ")}`);
  assert.ok(entries.some((e) => e.startsWith("scripts/")), "ZIP includes scripts/");
  assert.ok(entries.some((e) => e.startsWith("styles/")), "ZIP includes styles/");
  assert.ok(entries.some((e) => e.startsWith("lang/")), "ZIP includes lang/");
  assert.ok(entries.includes("README.md"), "ZIP includes README.md");
  assert.ok(entries.includes("LICENSE"), "ZIP includes LICENSE");
  assert.ok(entries.includes("scripts/confirmation.js"), "ZIP includes confirmation helper");
  assert.ok(entries.includes("RELEASE_NOTES.md"), "ZIP includes release notes");
  assert.ok(entries.includes("docs/NELTEMPO_0.5.0_TEST_PLAN.md"), "ZIP includes 0.5.0 runtime plan");
  assert.ok(entries.includes("docs/NELTEMPO_0.5.0_PF2E_TIMING_AUDIT.md"), "ZIP includes PF2e timing audit");
  assert.ok(entries.includes("docs/RELEASE_NOTES_0.5.0.md"), "ZIP includes 0.5.0 release notes");
  assert.ok(entries.includes("docs/NELTEMPO_0.6.0_TEST_PLAN.md"), "ZIP includes 0.6.0 runtime plan");
  assert.ok(entries.includes("docs/RELEASE_NOTES_0.6.0.md"), "ZIP includes 0.6.0 release notes");
  assert.ok(entries.includes("docs/GM_MACROS.md"), "ZIP includes GM macros");
  assert.ok(entries.includes("scripts/activation-timing.js"), "ZIP includes activation timing helper");
  assert.equal(entries.some((e) => e.startsWith(".git")), false);
  assert.equal(entries.some((e) => e.startsWith("tests/")), false);
  assert.equal(entries.some((e) => e.startsWith("node_modules/")), false);
  assert.equal(entries.some((e) => e.startsWith("dist/")), false);
  assert.equal(entries.some((e) => /(^|\/)(\.cache|cache|caches|credentials?)(\/|$)/i.test(e)), false);
  assert.equal(entries.some((e) => /(^|\/)(\.env|credentials?\.json|secrets?\.json)$/i.test(e)), false);

  const size = statSync(zipPath).size;
  assert.ok(size > 100, "ZIP should not be empty");
  console.log(`Package ZIP validated (${entries.length} entries, ${size} bytes).`);
} else {
  console.log("Package ZIP not present yet; skipping archive content checks.");
}

// package.json test script exists
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
assert.equal(pkg.version, "0.7.0");
assert.ok(pkg.scripts?.test);
assert.ok(pkg.scripts?.check);
const manifest = JSON.parse(readFileSync(join(root, "module.json"), "utf8"));
assert.equal(manifest.id, "nel-dynamic-initiative");
assert.equal(manifest.title, "NelTempo");
assert.equal(manifest.version, "0.7.0");
assert.match(manifest.download, /\/v0\.7\.0-rc1\/dynamic-initiative\.zip$/);

console.log("Dynamic Initiative package-validate tests passed.");
