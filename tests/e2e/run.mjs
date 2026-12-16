/**
 * NelTempo end-to-end test: a real Foundry server, a GM client and a player
 * client, one full round in the Side Bar layout, plus layout checks at tablet
 * sizes. Runs against a throwaway sandbox (see sandbox.mjs).
 *
 *   npm run test:e2e
 *
 * Env: FOUNDRY_MAIN, FOUNDRY_DATA, E2E_PORT (default 30001), E2E_BROWSER,
 *      E2E_HEADFUL=1 to watch, E2E_KEEP=1 to keep the sandbox for inspection.
 */
import assert from "node:assert/strict";
import { readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { artifactsDir, launchBrowser, sleep } from "./cdp.mjs";
import { createSandbox, defaultFoundryPaths, destroySandbox, launchWorld, startFoundry } from "./sandbox.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const port = Number(process.env.E2E_PORT ?? 30001);
const base = `http://localhost:${port}`;
// Same server, different origin: the player's cookies never collide with the GM's.
const playerBase = `http://127.0.0.1:${port}`;
const ndi = "game.combat?.getFlag('nel-dynamic-initiative', 'state')";

const steps = [];
async function step(name, fn) {
  const started = Date.now();
  process.stdout.write(`  • ${name} … `);
  await fn();
  steps.push(name);
  console.log(`ok (${((Date.now() - started) / 1000).toFixed(1)}s)`);
}

async function join_(page, url, userName) {
  await page.goto(`${url}/join`);
  await page.waitFor(`document.querySelector('select[name=userId]')`, { label: "join form" });
  await page.eval(`
    const select = document.querySelector('select[name=userId]');
    const option = [...select.options].find((o) => o.textContent.trim() === ${JSON.stringify(userName)});
    if (!option) throw new Error('no user ${userName}');
    select.value = option.value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('button[type=submit][name=join], form#join-game button[type=submit], button[name=join]')?.click()
      ?? [...document.querySelectorAll('button')].find((b) => /join/i.test(b.textContent))?.click();
    return true;`);
  await page.waitFor(`typeof game !== 'undefined' && game.ready && game.user?.name === ${JSON.stringify(userName)}`, {
    timeout: 90000,
    label: `${userName} in game`,
  });
}

async function main() {
  const paths = defaultFoundryPaths();
  const sandbox = createSandbox(repoRoot, paths);
  console.log(`NelTempo e2e — sandbox ${sandbox}, port ${port}`);
  let foundry = null;
  let browser = null;
  let gm = null;
  let player = null;
  const artifacts = artifactsDir(repoRoot);
  for (const old of readdirSync(artifacts)) rmSync(join(artifacts, old), { force: true });
  try {
    await step("start Foundry and launch a fresh PF2e world", async () => {
      foundry = await startFoundry(sandbox, { main: paths.main, port });
      await launchWorld(port, foundry.log);
    });

    browser = await launchBrowser({
      profileDir: join(sandbox, "browser"),
      port: 9300 + (port % 100),
      headless: process.env.E2E_HEADFUL !== "1",
    });
    gm = await browser.newIsolatedPage("GM");
    player = await browser.newIsolatedPage("Player");

    await step("GM joins and enables NelTempo", async () => {
      await join_(gm, base, "Gamemaster");
      const enabled = await gm.eval(`game.modules.get('nel-dynamic-initiative')?.active`);
      if (!enabled) {
        await gm.eval(`await game.settings.set('core', 'moduleConfiguration', { 'nel-dynamic-initiative': true }); return true;`);
        await join_(gm, base, "Gamemaster");
      }
      assert.equal(await gm.eval(`game.modules.get('nel-dynamic-initiative')?.active`), true);
    });

    await step("build the encounter from PF2e compendiums", async () => {
      const info = await gm.eval(`
        const pick = async (packId, type, wanted, count) => {
          const pack = game.packs.get(packId);
          const index = await pack.getIndex({ fields: ['type', 'system.details.level.value'] });
          // Low-level creatures keep tokens small and the arena readable.
          const entries = index.filter((e) => e.type === type && (type !== 'npc' || (e.system?.details?.level?.value ?? 0) <= 2));
          const chosen = [];
          for (const name of wanted) {
            const hit = entries.find((e) => e.name === name || e.name.startsWith(name + ' '));
            if (hit && !chosen.includes(hit)) chosen.push(hit);
          }
          for (const e of entries) { if (chosen.length >= count) break; if (!chosen.includes(e)) chosen.push(e); }
          const actors = [];
          for (const e of chosen.slice(0, count)) actors.push(await game.actors.importFromCompendium(pack, e._id, {}, { renderSheet: false }));
          return actors;
        };
        const pcs = await pick('pf2e.iconics', 'character', ['Valeros', 'Kyra', 'Merisiel'], 3);
        const foes = await pick('pf2e.pathfinder-bestiary', 'npc', ['Goblin Warrior', 'Goblin Commando', 'Orc Brute'], 3);
        const player = await User.create({ name: 'E2E Player', role: CONST.USER_ROLES.PLAYER, character: pcs[0].id });
        await pcs[0].update({ ['ownership.' + player.id]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER });
        const scene = await Scene.create({ name: 'E2E Arena', width: 2000, height: 1400, grid: { size: 100 } });
        const tokens = [];
        [...pcs, ...foes].forEach((actor, i) => tokens.push(actor.prototypeToken.toObject ? { ...actor.prototypeToken.toObject(), actorId: actor.id, x: 300 + (i % 3) * 200, y: i < 3 ? 900 : 300 } : null));
        await scene.createEmbeddedDocuments('Token', tokens.filter(Boolean));
        await scene.activate();
        await game.settings.set('nel-dynamic-initiative', 'dockLayout', 'sidebar');
        await game.settings.set('nel-dynamic-initiative', 'autoAdvancePhases', true);
        await game.settings.set('nel-dynamic-initiative', 'activationTimingMode', 'phase');
        await game.settings.set('pf2e', 'metagame_tokenSetsNameVisibility', true);
        return { pcs: pcs.map((a) => a.id), foes: foes.map((a) => a.id), names: Object.fromEntries([...pcs, ...foes].map((a) => [a.id, a.name])) };`, { label: "build encounter" });
      globalThis.encounter = info;
      assert.equal(info.pcs.length, 3);
      assert.equal(info.foes.length, 3);
    });
    const { pcs, foes, names } = globalThis.encounter;
    const [hiddenFoe] = foes;
    let ids = null; // combatant ids by actor id, once combat exists

    await step("player joins on a second client", async () => {
      await join_(player, playerBase, "E2E Player");
      await player.waitFor(`canvas.scene?.name === 'E2E Arena'`, { label: "player on arena" });
    });

    await step("GM starts NelTempo (one enemy hidden) and prompts initiative", async () => {
      await gm.eval(`
        await game.scenes.getName('E2E Arena').view();
        await new Promise((r) => setTimeout(r, 800));
        await TokenDocument.createCombatants(canvas.scene.tokens.contents);
        await game.combat.combatants.find((c) => c.actorId === ${JSON.stringify(hiddenFoe)}).update({ hidden: true });
        await game.dynamicInitiative.start();
        await new Promise((r) => setTimeout(r, 1200));
        await game.dynamicInitiative.prompt();
        return true;`);
      ids = await gm.eval(`Object.fromEntries(game.combat.combatants.map((c) => [c.actorId, c.id]))`);
      await player.waitFor(`document.querySelector('.ndi-initiative-modal form')`, { label: "player prompt" });
    });
    const own = () => ids[pcs[0]];

    await step("player rolls initiative through the prompt and PF2e dialog", async () => {
      await player.eval(`document.querySelector('.ndi-initiative-modal button[type=submit]').click(); return true;`);
      // PF2e's modifier dialog (unless the user skips it).
      for (let i = 0; i < 30; i += 1) {
        const clicked = await player.eval(`
          const btn = [...document.querySelectorAll('button')].find((b) => /^Roll\\b/.test(b.textContent.trim()) && !b.closest('.ndi-initiative-modal'));
          if (btn) { btn.click(); return true; } return false;`);
        if (clicked) break;
        const done = await player.eval(`Boolean(${ndi}?.results?.[game.user.character && game.combat.combatants.find((c) => c.actorId === game.user.character.id)?.id])`);
        if (done) break;
        await sleep(300);
      }
      await gm.waitFor(`${ndi}.results?.[${JSON.stringify(own())}]`, { label: "GM received the player's roll" });
    });

    await step("GM rolls for the other PCs and advances to Vanguard", async () => {
      await gm.eval(`
        const { REQUESTS } = await import('/modules/nel-dynamic-initiative/scripts/constants.js');
        const { requestAction } = await import('/modules/nel-dynamic-initiative/scripts/controller.js');
        const state = () => ${ndi};
        const others = ${JSON.stringify(pcs.slice(1).map((actorId) => ids[actorId]))};
        const totals = [99, 1]; // one Vanguard, one Rearguard
        for (const [i, id] of others.entries()) {
          await requestAction(REQUESTS.SUBMIT_ROLL, { combatantId: id, promptId: state().promptId, total: totals[i], skill: 'perception', label: 'Perception' });
          await new Promise((r) => setTimeout(r, 400));
        }
        document.querySelectorAll('.ndi-initiative-modal [data-modal-action="cancel"]').forEach((b) => b.click());
        return true;`);
      // Make sure the player's own PC acts in Vanguard for the Delay/Undo steps.
      await gm.eval(`
        const { REQUESTS } = await import('/modules/nel-dynamic-initiative/scripts/constants.js');
        const { requestAction } = await import('/modules/nel-dynamic-initiative/scripts/controller.js');
        const own = game.combat.combatants.get(${JSON.stringify(own())});
        if (${ndi}.results?.[own.id]?.phase !== 'vanguard') {
          await requestAction(REQUESTS.PLACEMENT_APPLY, { combatantId: own.id, targetPhase: 'vanguard', mode: 'current-round' });
        }
        return true;`).catch(() => {});
      // Record what the player's client announces from here on.
      await player.eval(`
        window.__ndiEvents = [];
        for (const name of ['neltempo.phaseStarted', 'neltempo.roundStarted', 'neltempo.turnClaimed', 'neltempo.turnDelayed', 'neltempo.turnEnded', 'neltempo.combatEnded']) {
          Hooks.on(name, (payload) => window.__ndiEvents.push({ name, ...payload }));
        }
        window.__ndiBanners = [];
        new MutationObserver(() => {
          const banner = document.getElementById('ndi-phase-banner');
          if (banner && window.__ndiBanners.at(-1) !== banner.innerText) window.__ndiBanners.push(banner.innerText);
        }).observe(document.body, { childList: true });
        return true;`);
      await gm.eval(`document.querySelector('#ndi-dock [data-action="apply-phase"]').click(); return true;`);
      await gm.waitFor(`${ndi}.phase === 'vanguard' && ${ndi}.lifecycle?.status === 'open'`, { label: "vanguard open" });
      await player.waitFor(`!document.getElementById('ndi-dock') && document.querySelector('#ndi-sidebar .is-vanguard-section article')`, { label: "player sidebar in vanguard" });
    });

    await step("player sees only what they should", async () => {
      const view = await player.eval(`
        const sidebar = document.getElementById('ndi-sidebar');
        return {
          html: sidebar.outerHTML,
          enemy: [...sidebar.querySelectorAll('.is-enemy-section article .ndi-side-name')].map((e) => e.textContent),
          gmButtons: [...sidebar.querySelectorAll('[data-action="apply-phase"], [data-action="undo"], .ndi-overflow-toggle')].length,
        };`);
      assert.equal(view.gmButtons, 0, "no GM controls for the player");
      assert.equal(view.enemy.length, foes.length - 1, "hidden enemy is not shown");
      assert.ok(view.enemy.every((name) => name === "Unknown Creature"), `masked names: ${view.enemy}`);
      for (const foe of foes) assert.equal(view.html.includes(names[foe]), false, `name leaked: ${names[foe]}`);
    });

    const ownCard = `document.querySelector('#ndi-sidebar article[data-combatant-id="${own()}"]')`;
    const visibleFoe = () => ids[foes[1]];

    await step("player gets the phase banner, the event hooks and their turn glow", async () => {
      await player.waitFor(`window.__ndiBanners.some((text) => /vanguard/i.test(text))`, { label: "Vanguard banner on the player's screen" });
      const events = await player.eval(`window.__ndiEvents`);
      const started = events.find((e) => e.name === 'neltempo.phaseStarted' && e.phase === 'vanguard');
      assert.ok(started, `phaseStarted hook fired on the player: ${JSON.stringify(events)}`);
      assert.equal(started.ownedByViewer, true);
      assert.ok(started.combatantIds.includes(own()));
      const glowing = await player.eval(`[...document.querySelectorAll('#ndi-sidebar article.is-your-turn')].map((a) => a.dataset.combatantId)`);
      assert.deepEqual(glowing, [own()], "only the player's own portrait glows");
      assert.equal(await gm.eval(`document.querySelectorAll('#ndi-sidebar .is-your-turn').length`), 0, "the GM gets no cue");
      await player.screenshot(join(artifacts, "player-vanguard-sidebar.png"));
    });

    await step("portrait status: health, conditions and reactions", async () => {
      await gm.eval(`
        const own = game.combat.combatants.get(${JSON.stringify(own())});
        await own.actor.update({ 'system.attributes.hp.value': Math.max(1, Math.floor(own.actor.system.attributes.hp.max / 3)) });
        await own.actor.increaseCondition('frightened', { value: 2 });
        const foe = game.combat.combatants.get(${JSON.stringify(visibleFoe())});
        await foe.actor.update({ 'system.attributes.hp.value': Math.max(1, Math.floor(foe.actor.system.attributes.hp.max * 0.4)) });
        return true;`);
      await player.waitFor(`${ownCard}?.querySelector('.ndi-condition img')`, { label: "condition icon on the player's card" });
      const view = await player.eval(`
        const card = (id) => document.querySelector('#ndi-sidebar article[data-combatant-id="' + id + '"]');
        const own = card(${JSON.stringify(own())});
        const foe = card(${JSON.stringify(visibleFoe())});
        return {
          ownHealth: own.querySelector('.ndi-health')?.className,
          ownTitle: own.querySelector('.ndi-health')?.title,
          ownCondition: own.querySelector('.ndi-condition')?.title,
          ownPipIsButton: own.querySelector('.ndi-reaction-pip')?.tagName === 'BUTTON',
          foeHealth: foe.querySelector('.ndi-health')?.className,
          foeTitle: foe.querySelector('.ndi-health')?.title,
          foePipIsButton: foe.querySelector('.ndi-reaction-pip')?.tagName === 'BUTTON',
        };`);
      assert.match(view.ownHealth, /is-exact/);
      assert.match(view.ownTitle, /^\d+\/\d+ HP/);
      assert.match(view.ownCondition, /Frightened 2/);
      assert.equal(view.ownPipIsButton, true, "players can mark their own reaction");
      assert.match(view.foeHealth, /is-bloodied is-vague/);
      assert.equal(view.foeTitle, "Bloodied", "enemy health is vague for players");
      assert.equal(view.foePipIsButton, false, "players can't touch an enemy's reaction");
      await player.eval(`${ownCard}.querySelector('[data-action="toggle-reaction"]').click(); return true;`);
      await gm.waitFor(`${ndi}.reactionsUsed?.[${JSON.stringify(own())}] === true`, { label: "player's reaction marked used" });
      await player.waitFor(`${ownCard}?.querySelector('.ndi-reaction-pip.is-used')`, { label: "pip shows used" });
      await gm.eval(`
        const { REQUESTS } = await import('/modules/nel-dynamic-initiative/scripts/constants.js');
        const { requestAction } = await import('/modules/nel-dynamic-initiative/scripts/controller.js');
        await requestAction(REQUESTS.REACTION_TOGGLE, { combatantId: ${JSON.stringify(visibleFoe())} });
        return true;`);
      await gm.waitFor(`${ndi}.reactionsUsed?.[${JSON.stringify(visibleFoe())}] === true`, { label: "GM marked an enemy reaction" });
      await player.screenshot(join(artifacts, "player-portrait-status.png"));
    });
    await step("player claims their turn, then Delays", async () => {
      await player.eval(`${ownCard}.querySelector('.ndi-side-card-main').click(); return true;`);
      await gm.waitFor(`${ndi}.activeCombatantId === ${JSON.stringify(own())}`, { label: "claimed" });
      await player.waitFor(`${ownCard}?.querySelector('[data-action="delay"]:not([disabled])')`, { label: "delay enabled" });
      await player.eval(`${ownCard}.querySelector('[data-action="delay"]').click(); return true;`);
      await gm.waitFor(`Object.keys(${ndi}.delayed ?? {}).length === 1`, { label: "delayed" });
      await player.waitFor(`${ownCard}?.closest('.is-rearguard-section')`, { label: "player card moved to Rearguard" });
    });

    await step("GM Undo restores the player's turn on both clients", async () => {
      await gm.eval(`document.querySelector('#ndi-sidebar .ndi-side-footer [data-action="undo"]').click(); return true;`);
      await sleep(600);
      await gm.eval(`[...document.querySelectorAll('dialog button, .application button')].find((b) => /^(yes|undo|confirm)/i.test(b.textContent.trim()))?.click(); return true;`);
      await gm.waitFor(`Object.keys(${ndi}.delayed ?? {}).length === 0`, { label: "undo applied" });
      const notice = await gm.eval(`[...document.querySelectorAll('#notifications .notification')].map((n) => n.textContent).find((text) => /Undid/.test(text)) ?? ''`);
      const ownName = await gm.eval(`game.combat.combatants.get(${JSON.stringify(own())}).name`);
      assert.ok(notice.includes(ownName), `undo notice names the combatant: "${notice}"`);
      assert.equal(notice.includes(own()), false, `undo notice shows a raw id: "${notice}"`);
      await player.waitFor(`${ownCard}?.closest('.is-vanguard-section')`, { label: "player card back in Vanguard" });
    });

    await step("player ends their turn; GM finishes Vanguard → Enemy auto-advances", async () => {
      await player.waitFor(`${ownCard}?.querySelector('[data-action="end-turn"]')`, { label: "end turn available" });
      await player.eval(`${ownCard}.querySelector('[data-action="end-turn"]').click(); return true;`);
      await gm.waitFor(`(await import('/modules/nel-dynamic-initiative/scripts/lifecycle.js')).getCombatantLifecycleStatus(${ndi}.lifecycle, ${JSON.stringify(own())}).resolvedForAdvancement`, { label: "player turn ended" });
      await gm.eval(`
        const { REQUESTS } = await import('/modules/nel-dynamic-initiative/scripts/constants.js');
        const { requestAction } = await import('/modules/nel-dynamic-initiative/scripts/controller.js');
        const { getCombatantLifecycleStatus } = await import('/modules/nel-dynamic-initiative/scripts/lifecycle.js');
        const state = ${ndi};
        if (state.phase === 'vanguard') {
          for (const id of state.lifecycle.roster) {
            if (getCombatantLifecycleStatus(state.lifecycle, id).resolvedForAdvancement) continue;
            if (id === ${JSON.stringify(own())}) continue;
            await requestAction(REQUESTS.CLAIM, { combatantId: id });
            await requestAction(REQUESTS.END_TURN, { combatantId: id });
          }
        }
        return true;`);
      await gm.waitFor(`${ndi}.phase === 'enemy'`, { label: "auto-advanced to Enemy", timeout: 20000 });
      const header = await player.eval(`document.querySelector('#ndi-sidebar .is-acting .ndi-side-header')?.innerText ?? ''`);
      assert.match(header, new RegExp(`0/${foes.length - 1}`), `player counts visible enemies only: ${header}`);
      // Enemy start of turn: their reaction is back; the player's (Vanguard) stays spent.
      await gm.waitFor(`!${ndi}.reactionsUsed?.[${JSON.stringify(visibleFoe())}]`, { label: "enemy reaction restored at Enemy phase" });
      assert.equal(await gm.eval(`${ndi}.reactionsUsed?.[${JSON.stringify(own())}] === true`), true);
      assert.equal(await player.eval(`document.querySelectorAll('#ndi-sidebar .is-your-turn').length`), 0, "glow ends with the turn");
      await player.waitFor(`window.__ndiBanners.some((text) => /enemy phase/i.test(text))`, { label: "Enemy banner" });
      const events = await player.eval(`window.__ndiEvents.map((e) => e.name + ':' + (e.phase ?? '') + ':' + (e.combatantId ?? ''))`);
      assert.ok(events.includes(`neltempo.turnEnded:vanguard:${own()}`), `turnEnded hook for the player's turn: ${events}`);
      assert.ok(!events.some((e) => e.endsWith(`:${ids[hiddenFoe]}`)), "no hook names the hidden enemy");
      // Same status on the Carousel layout (this device only).
      await player.eval(`await game.settings.set('nel-dynamic-initiative', 'dockLayoutClient', 'carousel'); return true;`);
      await player.waitFor(`document.querySelector('#ndi-dock .ndi-portrait .ndi-health')`, { label: "carousel shows health bars" });
      // The carousel shows the acting phase: the two enemies the player can see.
      const carousel = await player.eval(`({
        bars: [...document.querySelectorAll('#ndi-dock .ndi-portrait .ndi-health')].map((el) => el.className),
        foePip: document.querySelector('#ndi-dock .ndi-portrait[data-combatant-id="${visibleFoe()}"] > .ndi-reaction-pip'),
      }) && {
        bars: [...document.querySelectorAll('#ndi-dock .ndi-portrait .ndi-health')].map((el) => el.className),
        foePip: document.querySelector('#ndi-dock .ndi-portrait[data-combatant-id="${visibleFoe()}"] > .ndi-reaction-pip')?.outerHTML ?? '',
      }`);
      assert.equal(carousel.bars.length, foes.length - 1, `carousel health bars: ${carousel.bars}`);
      assert.ok(carousel.bars.every((c) => /is-vague/.test(c)), "enemy bars are vague for the player");
      assert.match(carousel.foePip, /^<span class="ndi-reaction-pip"/, "enemy reaction restored, read-only for the player");
      await player.screenshot(join(artifacts, "player-carousel-status.png"));
      await player.eval(`await game.settings.set('nel-dynamic-initiative', 'dockLayoutClient', 'world'); return true;`);
      await player.waitFor(`document.getElementById('ndi-sidebar')`, { label: "back to the side bar" });
    });

    await step("GM resolves Enemy and Rearguard → round 2 Initiative", async () => {
      await gm.eval(`
        const { REQUESTS } = await import('/modules/nel-dynamic-initiative/scripts/constants.js');
        const { requestAction } = await import('/modules/nel-dynamic-initiative/scripts/controller.js');
        await requestAction(REQUESTS.END_REMAINING, {});
        return true;`);
      await gm.waitFor(`${ndi}.phase === 'rearguard'`, { label: "rearguard" });
      await gm.eval(`
        const { REQUESTS } = await import('/modules/nel-dynamic-initiative/scripts/constants.js');
        const { requestAction } = await import('/modules/nel-dynamic-initiative/scripts/controller.js');
        await requestAction(REQUESTS.END_REMAINING, {});
        return true;`);
      await gm.waitFor(`${ndi}.phase === 'initiative' && ${ndi}.round === 2`, { label: "round 2", timeout: 20000 });
    });

    await step("layouts fit at small screen sizes (no overlap, on screen)", async () => {
      const problems = [];
      for (const [width, height] of [[1024, 768], [1280, 800]]) { // Foundry's minimum is 1024x768
        for (const layout of ["sidebar", "carousel"]) {
          await gm.setViewport(width, height);
          await gm.eval(`await game.settings.set('nel-dynamic-initiative', 'dockLayoutClient', ${JSON.stringify(layout)}); return true;`);
          await sleep(700);
          const report = await gm.eval(`
            const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom) }; };
            const dock = rect(document.getElementById('ndi-dock'));
            const side = rect(document.getElementById('ndi-sidebar'));
            const cards = [...document.querySelectorAll('#ndi-sidebar .ndi-side-card')].map(rect);
            const foundrySidebar = rect(document.getElementById('sidebar'));
            const clipped = [...document.querySelectorAll('#ndi-dock .ndi-zone-portraits')].filter((el) => el.scrollWidth > el.clientWidth + 2).length;
            return { dock, side, cards, foundrySidebar, clipped, vw: innerWidth, vh: innerHeight };`);
          const tag = `${layout} ${width}x${height}`;
          const off = (r) => r && (r.l < 0 || r.t < 0 || r.r > report.vw + 1 || r.b > report.vh + 1);
          if (off(report.dock)) problems.push(`${tag}: dock off screen ${JSON.stringify(report.dock)}`);
          if (report.dock && report.dock.b - report.dock.t > report.vh * 0.5) problems.push(`${tag}: dock taller than half the screen (${report.dock.b - report.dock.t}px)`);
          const cardOverlap = report.dock && report.cards.find((c) => c && !(c.r <= report.dock.l || c.l >= report.dock.r || c.b <= report.dock.t || c.t >= report.dock.b));
          if (cardOverlap) problems.push(`${tag}: dock covers a side bar card ${JSON.stringify({ dock: report.dock, card: cardOverlap })}`);
          if (report.cards.some(off)) problems.push(`${tag}: side card off screen`);
          const overlaps = (a, b) => a && b && !(a.r <= b.l || a.l >= b.r || a.b <= b.t || a.t >= b.b);
          if (overlaps(report.dock, report.foundrySidebar)) problems.push(`${tag}: dock runs under Foundry's sidebar ${JSON.stringify({ dock: report.dock, sidebar: report.foundrySidebar })}`);
          if (report.clipped) problems.push(`${tag}: ${report.clipped} zone(s) clip their portraits`);
          await gm.screenshot(join(artifacts, `layout-${layout}-${width}x${height}.png`));
        }
      }
      await gm.eval(`await game.settings.set('nel-dynamic-initiative', 'dockLayoutClient', 'world'); return true;`);
      await gm.setViewport(1600, 900);
      assert.deepEqual(problems, []);
    });

    await step("GM ends combat; player UI closes and gets the timing summary", async () => {
      await gm.eval(`document.querySelectorAll('.ndi-initiative-modal [data-modal-action="cancel"]').forEach((b) => b.click()); await game.dynamicInitiative.end(); return true;`);
      await player.waitFor(`!document.getElementById('ndi-sidebar') && !document.getElementById('ndi-dock')`, { label: "player UI removed" });
      await player.waitFor(`game.messages.contents.some((m) => m.content.includes('ndi-combat-timing-summary'))`, { label: "summary in player chat" });
    });

    // --- Second encounter: a familiar, a goblin squad, a hazard, Avoid Notice ---
    let groupIds = null;
    const req = `const { REQUESTS } = await import('/modules/nel-dynamic-initiative/scripts/constants.js');
        const { requestAction } = await import('/modules/nel-dynamic-initiative/scripts/controller.js');`;

    await step("second encounter: familiar, identical goblins, a hazard; Avoid Notice", async () => {
      groupIds = await gm.eval(`
        const pc = game.actors.get(${JSON.stringify(pcs[0])});
        const playerUser = game.users.getName('E2E Player');
        const owl = await Actor.create({ name: 'E2E Owl', type: 'familiar', system: { master: { id: pc.id } },
          ownership: { [playerUser.id]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER } });
        // An animal-companion stand-in: another iconic the player owns, linked by the GM.
        const iconics = game.packs.get('pf2e.iconics');
        const used = new Set(game.actors.filter((a) => a.type === 'character').map((a) => a.name));
        const spare = (await iconics.getIndex({ fields: ['type'] })).find((e) => e.type === 'character' && !used.has(e.name));
        const wolf = await game.actors.importFromCompendium(iconics, spare._id, { name: 'E2E Companion' }, { renderSheet: false });
        await wolf.update({ ['ownership.' + playerUser.id]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER });
        // Three copies of one of the encounter's enemies make the squad.
        const goblin = game.actors.get(${JSON.stringify(foes[1])});
        const hazards = game.packs.get('pf2e.hazards');
        const hazardIndex = await hazards.getIndex();
        const hazardEntry = hazardIndex.find((e) => /blade|pillar|pit/i.test(e.name)) ?? hazardIndex.contents[0];
        const hazard = await game.actors.importFromCompendium(hazards, hazardEntry._id, {}, { renderSheet: false });
        const actions = game.packs.get('pf2e.actionspf2e');
        const avoidEntry = (await actions.getIndex()).find((e) => e.name === 'Avoid Notice');
        const avoid = await actions.getDocument(avoidEntry._id);
        const [item] = await pc.createEmbeddedDocuments('Item', [avoid.toObject()]);
        await pc.update({ 'system.exploration': [item.id] });
        const token = (actor, x, y) => ({ ...actor.prototypeToken.toObject(), actorId: actor.id, x, y });
        const extra = [token(owl, 400, 1100), token(wolf, 600, 1100), token(hazard, 1500, 600)];
        // Three of that enemy in total on the scene.
        const have = canvas.scene.tokens.filter((t) => t.actorId === goblin.id).length;
        for (let i = have; i < 3; i += 1) extra.push(token(goblin, 1100 + i * 120, 200));
        await canvas.scene.createEmbeddedDocuments('Token', extra);
        await game.settings.set('nel-dynamic-initiative', 'autoSquads', true);
        await TokenDocument.createCombatants(canvas.scene.tokens.contents);
        await game.dynamicInitiative.start();
        await new Promise((r) => setTimeout(r, 1200));
        const wolfCombatant = game.combat.combatants.find((c) => c.actorId === wolf.id);
        const ownCombatant = game.combat.combatants.find((c) => c.actorId === pc.id);
        const { REQUESTS } = await import('/modules/nel-dynamic-initiative/scripts/constants.js');
        const { requestAction } = await import('/modules/nel-dynamic-initiative/scripts/controller.js');
        await requestAction(REQUESTS.GROUP_COMPANION, { combatantId: wolfCombatant.id, leaderId: ownCombatant.id });
        await new Promise((r) => setTimeout(r, 500));
        const byActor = (id) => game.combat.combatants.filter((c) => c.actorId === id).map((c) => c.id);
        return { own: byActor(pc.id)[0], owl: byActor(owl.id)[0] ?? null, owlActor: owl.id, wolf: byActor(wolf.id)[0], goblins: byActor(goblin.id), hazard: byActor(hazard.id)[0], pcActor: pc.id };`, { label: "second encounter" });
      const links = await gm.eval(`${ndi}.links`);
      assert.equal(groupIds.owl, null, "PF2e keeps the familiar out of the encounter");
      assert.deepEqual(links[groupIds.wolf], { leader: groupIds.own, kind: "companion", side: "party" }, "companion linked to its master");
      const squadLeader = groupIds.goblins.find((id) => !links[id]);
      assert.ok(squadLeader, `a squad leader: ${JSON.stringify(links)}`);
      groupIds.squadLeader = squadLeader;
      for (const id of groupIds.goblins.filter((g) => g !== squadLeader)) {
        assert.equal(links[id]?.leader, squadLeader, "identical goblins stacked into one squad");
      }
      assert.equal(groupIds.goblins.length, 3);
    });

    await step("round 1 prompt suggests Stealth for Avoid Notice; the companion gets no prompt", async () => {
      await gm.eval(`await game.dynamicInitiative.prompt(); return true;`);
      await player.waitFor(`document.querySelector('.ndi-initiative-modal form')`, { label: "player prompt" });
      await sleep(1000);
      const prompt = await player.eval(`({
        count: document.querySelectorAll('.ndi-initiative-modal').length,
        skill: document.querySelector('.ndi-initiative-modal select[name=skill]').value,
        hint: document.querySelector('.ndi-initiative-modal .ndi-modal-hint')?.textContent ?? '',
        name: document.querySelector('.ndi-initiative-modal h3')?.textContent ?? '',
      })`);
      assert.equal(prompt.count, 1, "only the PC is prompted, not the companion");
      assert.equal(prompt.skill, "stealth");
      assert.match(prompt.hint, /Avoid Notice/);
      await player.screenshot(join(artifacts, "player-prompt-avoid-notice.png"));
      await player.eval(`document.querySelector('.ndi-initiative-modal button[type=submit]').click(); return true;`);
      for (let i = 0; i < 30; i += 1) {
        const clicked = await player.eval(`
          const btn = [...document.querySelectorAll('button')].find((b) => /^Roll\\b/.test(b.textContent.trim()) && !b.closest('.ndi-initiative-modal'));
          if (btn) { btn.click(); return true; } return false;`);
        if (clicked) break;
        if (await gm.eval(`Boolean(${ndi}.results?.[${JSON.stringify(groupIds.own)}])`)) break;
        await sleep(300);
      }
      await gm.waitFor(`${ndi}.results?.[${JSON.stringify(groupIds.own)}]`, { label: "Stealth roll received" });
      const after = await gm.eval(`({
        skill: ${ndi}.results[${JSON.stringify(groupIds.own)}].skill,
        remembered: ${ndi}.lastSkills?.[${JSON.stringify(groupIds.own)}] ?? null,
        flag: game.actors.get(${JSON.stringify(groupIds.pcActor)}).getFlag('nel-dynamic-initiative', 'lastInitiativeSkill') ?? null,
      })`);
      assert.equal(after.skill, "stealth");
      assert.notEqual(after.remembered, "stealth", "an exploration roll isn't remembered as the habit");
      assert.notEqual(after.flag, "stealth");
    });

    const companionCard = () => `document.querySelector('#ndi-sidebar article.is-companion[data-combatant-id="${groupIds.wolf}"]')`;
    const familiarCard = () => `document.querySelector('#ndi-sidebar article.is-familiar[data-familiar-actor-id="${groupIds.owlActor}"]')`;
    const masterCard = () => `document.querySelector('#ndi-sidebar article[data-combatant-id="${groupIds.own}"]')`;

    await step("Vanguard: companion and familiar sit under their master and slide out less far", async () => {
      await gm.eval(`${req}
        const state = () => ${ndi};
        const others = game.combat.combatants.filter((c) => c.actor?.type === 'character' && c.id !== ${JSON.stringify(groupIds.own)} && c.id !== ${JSON.stringify(groupIds.wolf)});
        const totals = [99, 1];
        for (const [i, c] of others.entries()) {
          await requestAction(REQUESTS.SUBMIT_ROLL, { combatantId: c.id, promptId: state().promptId, total: totals[i] ?? 1, skill: 'perception', label: 'Perception' });
          await new Promise((r) => setTimeout(r, 300));
        }
        if (state().results?.[${JSON.stringify(groupIds.own)}]?.phase !== 'vanguard') {
          await requestAction(REQUESTS.PLACEMENT_APPLY, { combatantId: ${JSON.stringify(groupIds.own)}, targetPhase: 'vanguard', mode: 'current-round' });
        }
        document.querySelectorAll('.ndi-initiative-modal [data-modal-action="cancel"]').forEach((b) => b.click());
        await requestAction(REQUESTS.SET_PHASE, { phase: 'vanguard' });
        return true;`);
      await gm.waitFor(`${ndi}.phase === 'vanguard' && ${ndi}.lifecycle?.status === 'open'`, { label: "vanguard open" });
      const roster = await gm.eval(`${ndi}.lifecycle.roster`);
      const at = roster.indexOf(groupIds.own);
      assert.equal(roster[at + 1], groupIds.wolf, `companion acts right after its master: ${roster}`);
      await player.waitFor(`${companionCard()}`, { label: "companion card" });
      await sleep(800);
      const layout = await player.eval(`
        const master = ${masterCard()};
        const wolf = ${companionCard()};
        const owl = ${familiarCard()};
        const shift = (el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).m41;
        return {
          order: [master.nextElementSibling === wolf, wolf?.nextElementSibling === owl],
          sections: [wolf?.closest('.ndi-side-section')?.dataset.lane, owl?.closest('.ndi-side-section')?.dataset.lane],
          masterShift: shift(master), wolfShift: shift(wolf), owlShift: shift(owl),
          masterHeight: master.querySelector('.ndi-side-card-main').getBoundingClientRect().height,
          wolfHeight: wolf.querySelector('.ndi-side-card-main').getBoundingClientRect().height,
        };`);
      assert.deepEqual(layout.order, [true, true], `companion then familiar directly under the master: ${JSON.stringify(layout)}`);
      assert.deepEqual(layout.sections, ["vanguard", "vanguard"]);
      assert.ok(layout.wolfShift > 0 && layout.wolfShift < layout.masterShift, `slides less far: ${JSON.stringify(layout)}`);
      assert.ok(layout.owlShift > 0 && layout.owlShift < layout.masterShift, `familiar slides less far: ${JSON.stringify(layout)}`);
      assert.ok(layout.wolfHeight < layout.masterHeight, "companion card is smaller");
      await player.screenshot(join(artifacts, "player-companion.png"));
    });

    await step("ending the master's turn ends the companion's too", async () => {
      await player.eval(`${masterCard()}.querySelector('.ndi-side-card-main').click(); return true;`);
      await gm.waitFor(`${ndi}.activeCombatantId === ${JSON.stringify(groupIds.own)}`, { label: "master claimed" });
      // Clicking the companion claims through its master.
      await player.waitFor(`${masterCard()}?.querySelector('[data-action="end-turn"]')`, { label: "end turn" });
      await player.eval(`${masterCard()}.querySelector('[data-action="end-turn"]').click(); return true;`);
      await gm.waitFor(`await (async () => { const { getCombatantLifecycleStatus } = await import('/modules/nel-dynamic-initiative/scripts/lifecycle.js');
        const l = ${ndi}.lifecycle; return getCombatantLifecycleStatus(l, ${JSON.stringify(groupIds.own)}).resolvedForAdvancement
          && getCombatantLifecycleStatus(l, ${JSON.stringify(groupIds.wolf)}).resolvedForAdvancement; })()`, { label: "both turns ended" });
      await gm.eval(`${req}
        const { getCombatantLifecycleStatus } = await import('/modules/nel-dynamic-initiative/scripts/lifecycle.js');
        const state = ${ndi};
        for (const id of state.lifecycle.roster) {
          if (getCombatantLifecycleStatus(state.lifecycle, id).resolvedForAdvancement) continue;
          await requestAction(REQUESTS.CLAIM, { combatantId: id });
          await requestAction(REQUESTS.END_TURN, { combatantId: id });
        }
        return true;`);
      await gm.waitFor(`${ndi}.phase === 'enemy' && ${ndi}.lifecycle?.status === 'open'`, { label: "enemy phase", timeout: 20000 });
    });

    await step("Enemy: one stacked squad card; one End Turn ends every goblin", async () => {
      const squadCard = `document.querySelector('#ndi-sidebar article[data-combatant-id="${groupIds.squadLeader}"]')`;
      await player.waitFor(`${squadCard}?.dataset.squadSize === '3'`, { label: "player squad card" });
      const views = {
        player: await player.eval(`({ name: ${squadCard}.querySelector('.ndi-side-name').textContent, bars: ${squadCard}.querySelectorAll('.ndi-squad-hp').length,
          members: ${JSON.stringify(groupIds.goblins)}.filter((id) => id !== ${JSON.stringify(groupIds.squadLeader)} && document.querySelector('#ndi-sidebar article[data-combatant-id="' + id + '"]')).length })`),
        gm: await gm.eval(`${squadCard}.querySelector('.ndi-side-name').textContent`),
      };
      assert.match(views.player.name, /^Unknown Creature ×3$/, `player squad name: ${views.player.name}`);
      assert.equal(views.player.bars, 3, "a health bar per member");
      assert.equal(views.player.members, 0, "members aren't drawn separately");
      assert.match(views.gm, /×3$/);
      const header = await player.eval(`document.querySelector('#ndi-sidebar .is-enemy-section .ndi-side-progress')?.textContent ?? ''`);
      assert.equal(header, "0/3", "a squad counts once in the phase progress");
      await player.screenshot(join(artifacts, "player-squad.png"));
      const follower = groupIds.goblins.find((id) => id !== groupIds.squadLeader);
      await gm.eval(`${req}
        await requestAction(REQUESTS.CLAIM, { combatantId: ${JSON.stringify(follower)} });
        return true;`);
      await gm.waitFor(`${ndi}.activeCombatantId === ${JSON.stringify(groupIds.squadLeader)}`, { label: "claiming a member claims the squad" });
      await gm.eval(`${req}
        await requestAction(REQUESTS.END_TURN, { combatantId: ${JSON.stringify(groupIds.squadLeader)} });
        return true;`);
      await gm.waitFor(`await (async () => { const { getCombatantLifecycleStatus } = await import('/modules/nel-dynamic-initiative/scripts/lifecycle.js');
        const l = ${ndi}.lifecycle; return ${JSON.stringify(groupIds.goblins)}.every((id) => getCombatantLifecycleStatus(l, id).resolvedForAdvancement); })()`,
      { label: "all three goblins ended" });
    });

    await step("Hazard phase follows Rearguard, then round 2 skips the exploration hint", async () => {
      await gm.eval(`${req} if (${ndi}.phase === 'enemy') await requestAction(REQUESTS.END_REMAINING, {}); return true;`);
      await gm.waitFor(`${ndi}.phase === 'rearguard'`, { label: "rearguard", timeout: 20000 });
      await gm.eval(`${req} await requestAction(REQUESTS.END_REMAINING, {}); return true;`);
      await gm.waitFor(`${ndi}.phase === 'hazard' && ${ndi}.lifecycle?.status === 'open'`, { label: "hazard phase", timeout: 20000 });
      assert.deepEqual(await gm.eval(`${ndi}.lifecycle.roster`), [groupIds.hazard]);
      await player.waitFor(`document.querySelector('#ndi-sidebar .is-hazard-section.is-acting')`, { label: "player hazard section" });
      await player.waitFor(`window.__ndiBanners.some((text) => /hazards/i.test(text))`, { label: "Hazards banner" });
      await player.screenshot(join(artifacts, "player-hazard-phase.png"));
      await gm.eval(`${req} await requestAction(REQUESTS.END_REMAINING, {}); return true;`);
      await gm.waitFor(`${ndi}.phase === 'initiative' && ${ndi}.round === 2`, { label: "round 2", timeout: 20000 });
      await gm.eval(`await game.dynamicInitiative.prompt(); return true;`);
      await player.waitFor(`document.querySelector('.ndi-initiative-modal form')`, { label: "round 2 prompt" });
      const prompt = await player.eval(`({ skill: document.querySelector('.ndi-initiative-modal select[name=skill]').value,
        hint: Boolean(document.querySelector('.ndi-initiative-modal .ndi-modal-hint')) })`);
      assert.notEqual(prompt.skill, "stealth", "round 2 is back to the usual skill");
      assert.equal(prompt.hint, false);
      await player.eval(`document.querySelectorAll('.ndi-initiative-modal [data-modal-action="cancel"]').forEach((b) => b.click()); return true;`);
      await gm.eval(`document.querySelectorAll('.ndi-initiative-modal [data-modal-action="cancel"]').forEach((b) => b.click()); await game.dynamicInitiative.end(); return true;`);
      await player.waitFor(`!document.getElementById('ndi-sidebar') && !document.getElementById('ndi-dock')`, { label: "UI closed" });
    });

    await step("no NelTempo errors in either client", async () => {
      const ours = (page) => page.console.filter((entry) =>
        ["error", "exception", "assert"].includes(entry.type) && /nel-dynamic-initiative|NelTempo|ndi-/i.test(`${entry.text} ${entry.url}`));
      const errors = [...ours(gm), ...ours(player)];
      assert.deepEqual(errors, [], JSON.stringify(errors, null, 2));
    });

    console.log(`\nNelTempo e2e passed (${steps.length} steps).`);
  } catch (error) {
    console.log("FAILED");
    for (const page of [gm, player]) {
      if (!page) continue;
      await page.screenshot(join(artifacts, `failure-${page.name}.png`)).catch(() => {});
    }
    console.error(error);
    if (foundry) console.error("--- Foundry log tail ---\n" + foundry.log().slice(-1500));
    process.exitCode = 1;
  } finally {
    await browser?.close();
    foundry?.child.kill();
    await sleep(1500);
    if (process.env.E2E_KEEP === "1") console.log(`Sandbox kept at ${sandbox}`);
    else destroySandbox(sandbox);
  }
}

await main();
