/**
 * Throwaway Foundry data folder for end-to-end tests.
 *
 * Never touches the real data folder: it copies the license and the PF2e
 * system (Foundry migrates and writes compendium packs at launch, so they must
 * not be shared with a real install), copies THIS repo's module in, and
 * creates a fresh empty world. Everything lives under the OS temp folder and
 * is removed afterwards.
 */
import { spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const MODULE_ID = "nel-dynamic-initiative";
export const WORLD_ID = "neltempo-e2e";

export function defaultFoundryPaths() {
  const appData = process.env.LOCALAPPDATA ?? join(process.env.HOME ?? "", ".local", "share");
  return {
    main: process.env.FOUNDRY_MAIN ?? "C:/Program Files/Foundry Virtual Tabletop/resources/app/main.js",
    data: process.env.FOUNDRY_DATA ?? join(appData, "FoundryVTT"),
  };
}

/** Runtime files of the module, as installed. */
const MODULE_FILES = ["module.json", "README.md", "LICENSE", "CHANGELOG.md", "scripts", "styles", "lang", "assets"];
const DEV_ONLY = ["scripts/pack.mjs", "scripts/check.mjs"];

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

/** "14.371" from the installed Foundry, so the world manifest is accepted as current. */
function coreVersionFor(main) {
  const pkg = readJson(join(dirname(main), "package.json"));
  const release = pkg.release ?? {};
  return release.generation && release.build ? `${release.generation}.${release.build}` : String(pkg.version ?? "14");
}

export function createSandbox(repoRoot, { data, main } = defaultFoundryPaths()) {
  const license = join(data, "Config", "license.json");
  const pf2e = join(data, "Data", "systems", "pf2e");
  if (!existsSync(license)) throw new Error(`No Foundry license at ${license} (set FOUNDRY_DATA).`);
  if (!existsSync(pf2e)) throw new Error(`PF2e system not found at ${pf2e}.`);

  const root = mkdtempSync(join(tmpdir(), "neltempo-e2e-"));
  mkdirSync(join(root, "Config"), { recursive: true });
  mkdirSync(join(root, "Data", "systems"), { recursive: true });
  mkdirSync(join(root, "Data", "modules", MODULE_ID), { recursive: true });
  mkdirSync(join(root, "Data", "worlds", WORLD_ID), { recursive: true });
  cpSync(license, join(root, "Config", "license.json"));
  cpSync(pf2e, join(root, "Data", "systems", "pf2e"), {
    recursive: true,
    // A live install may hold LevelDB LOCK files; the copy needs none of them.
    filter: (source) => !/[\\/]LOCK$/.test(source),
  });

  const moduleDir = join(root, "Data", "modules", MODULE_ID);
  for (const entry of MODULE_FILES) {
    const from = join(repoRoot, entry);
    if (existsSync(from)) cpSync(from, join(moduleDir, entry), { recursive: true });
  }
  for (const devFile of DEV_ONLY) rmSync(join(moduleDir, devFile), { force: true });

  writeFileSync(
    join(root, "Data", "worlds", WORLD_ID, "world.json"),
    JSON.stringify({
      id: WORLD_ID,
      title: "NelTempo E2E",
      system: "pf2e",
      coreVersion: coreVersionFor(main),
      systemVersion: readJson(join(pf2e, "system.json")).version,
      description: "Throwaway world created by NelTempo's end-to-end tests.",
      compatibility: { minimum: "14", verified: "14" },
    }, null, 2),
  );
  return root;
}

/** Remove the sandbox (only ever a folder this module created). */
export function destroySandbox(root) {
  if (!root || !/neltempo-e2e-[^\\/]+$/.test(root)) return;
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}

export async function startFoundry(sandbox, { main, port }) {
  const child = spawn(process.execPath, [main, `--dataPath=${sandbox}`, `--port=${port}`, "--noupnp", "--noupdate"], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (chunk) => (log += chunk));
  child.stderr.on("data", (chunk) => (log += chunk));
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    if (child.exitCode != null) throw new Error(`Foundry exited (${child.exitCode}):\n${log.slice(-2000)}`);
    const ok = await fetch(`http://localhost:${port}/`).then((r) => r.ok || r.status === 302).catch(() => false);
    if (ok) return { child, log: () => log };
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  child.kill();
  throw new Error(`Foundry did not start on port ${port}:\n${log.slice(-2000)}`);
}

export async function launchWorld(port, log) {
  // Setup actions need a session cookie, which the setup page hands out.
  const page = await fetch(`http://localhost:${port}/setup`, { redirect: "manual" });
  const cookie = (page.headers.getSetCookie?.() ?? [page.headers.get("set-cookie")])
    .filter(Boolean)
    .map((value) => value.split(";")[0])
    .join("; ");
  const response = await fetch(`http://localhost:${port}/setup`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: cookie,
      // Foundry rejects setup actions that don't come from its own page.
      Origin: `http://localhost:${port}`,
      Referer: `http://localhost:${port}/setup`,
    },
    body: JSON.stringify({ action: "launchWorld", world: WORLD_ID }),
  });
  if (!response.ok) throw new Error(`launchWorld failed: ${response.status} ${await response.text()}`);
  // A fresh world migrates every PF2e pack first, which can take minutes.
  const deadline = Date.now() + 5 * 60000;
  while (Date.now() < deadline) {
    if (log().includes("Launching World | Complete")) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("World did not finish launching within 5 minutes.");
}
