# NelTempo

*Formerly Dynamic Initiative.*

A portrait-driven combat controller for **Foundry VTT 14** and the **Pathfinder Second Edition** system.

NelTempo replaces a fixed individual initiative order with four encounter phases:

1. **Initiative** — Players choose a skill and roll against the current Enemy Initiative DC.
2. **Vanguard** — Successful PCs act in any order.
3. **Enemy** — The GM activates enemies in any order; player reactions resolve normally.
4. **Rearguard** — Failed PCs and Vanguard characters who delayed act in any order.

At the end of Rearguard, the GM changes to Initiative. The round advances, global round-transition effects can be resolved, and players roll again.

**Current development version:** 0.7.0 RC1
**Current stable version:** 0.5.0
**Module ID:** `nel-dynamic-initiative` (permanent: kept through 1.0 and beyond so saved combats, world settings, keybindings and macros keep working; the product name is NelTempo)
**Compatibility:** Foundry VTT V14 (verified 14.371), PF2e 8.1.2+ (verified 8.7.2), Forge VTT hosting. See [Support policy](#support-policy).

## Support policy

- **Foundry VTT:** V14 only. The manifest's maximum is `14`, so Foundry will not load NelTempo on a newer major version until it has been tested there. V15 support will be added in a release that is verified against a V15 build; older majors (V13 and earlier) are not supported.
- **PF2e system:** 8.1.2 minimum, verified on 8.7.2. Newer 8.x releases are expected to work; the verified version is raised after each playtest against a new PF2e release. PF2e 9.x is untested.
- **Module ID:** `nel-dynamic-initiative` is permanent, so upgrades never orphan saved combats, settings or macros.
- **Reporting:** include the Foundry build, PF2e version and NelTempo version from the module list when filing an issue.

## Installation

### Manifest URL (Forge / Foundry)

Paste this manifest URL into Forge or Foundry’s module installer:

```
https://raw.githubusercontent.com/nelthegm/NelTempo/main/module.json
```

This channel currently serves the **0.7.0** build (`v0.7.0-rc1`): the Side Bar layout, Whole Phase timing, auto-advance, player visibility fixes, phase banners and portrait status, the Hazard phase, companions, enemy squads and the round 1 exploration skill. The internal module ID remains `nel-dynamic-initiative`.

Direct ZIP (fallback):

```
https://github.com/nelthegm/NelTempo/releases/download/v0.7.0-rc1/dynamic-initiative.zip
```
### Manual ZIP install

1. Extract the ZIP (`dist/dynamic-initiative.zip` or the release archive).
2. Place the extracted folder in Foundry's `Data/modules` directory so that `module.json` is at `Data/modules/<folder>/module.json`.
3. Restart Foundry if it was running.
4. Open **Manage Modules** for the world.
5. Enable **NelTempo**.
6. Disable **Combat Carousel** for this world so the top-center portrait space is available.

## Starting an encounter

There are three supported workflows:

- Add tokens to Foundry's normal Combat Tracker, then click **Start NelTempo**.
- Select tokens on the canvas and click the top-center **NelTempo** launcher; the module creates an encounter from the selected tokens.
- Run this macro as a GM:

```js
game.dynamicInitiative.start();
```

## GM workflow

1. Confirm or edit the Enemy Initiative DC.
2. Select a suggested skill or leave **Last Used / Character Default**.
3. Click **Prompt Initiative**.
4. When rolls are complete, click **Next Phase** to enter **Vanguard**.
5. Players click eligible portraits to claim turns and use **End Turn** when finished.
6. Use **Next Phase** for **Enemy**, activate enemy portraits, then advance to **Rearguard**.
7. Advance from **Rearguard** to **Initiative** to begin the next round and prompt new checks.

Right-click any combatant portrait to open **NelTempo Combatant Controls**. Lifecycle processing actions are separate from administrative corrections: **End Turn** invokes the real PF2e end boundary, while **Mark Complete**, **Mark Skipped**, and **Mark Review** never replay PF2e mechanics. **Reopen Turn** restores only the NelTempo workflow and does not undo actor changes or permit a settled boundary to run twice.

NelTempo tracks real combatant Start/End boundaries only. Reactions do not create NelTempo turns, and readied actions do not create or reopen NelTempo turns. PF2e resolves both normally without changing NelTempo lifecycle state.

## Activation timing (0.6.0)

When **Track Combat Activation Time** is enabled, the primary GM records wall-clock time while a combatant is claimed through NelTempo, and may also start or pause observational timers with the GM macro `game.dynamicInitiative.toggleActivationTimer()` (select a token first). Timing is informational: it never starts or ends a PF2e turn, changes placement or eligibility, blocks advancement, or determines completion. Delay pauses timing without invoking End Turn; claiming the delayed combatant in Rearguard begins another activation session while retaining the same actual turn lifecycle. Multiple combatants may have running timers at once (for example, an active turn plus a reaction).

Clients may independently disable **Show Live Activation Timer** while world tracking continues. The timer updates locally about once per second without saving the Combat document on each tick. Normal NelTempo End Combat posts one public informational table containing activation count, total active time, average session time, and the encounter’s total active time. Hidden combatants use a neutral label. See `docs/GM_MACROS.md`.

## Source-linked timing (0.5.0)

NelTempo 0.5.0 hardens compatibility with PF2e's native turn-timing mechanics. Finite PF2e Effect items with a unique structured origin can follow that source combatant's actual Start or End instead of a phase transition. PF2e still owns Effect and Condition mechanics; NelTempo adds only the minimal boundary bookkeeping its non-sequential phase model requires. Ambiguous, missing, prose-only, Grabbed/Restrained, Grapple, and monster Grab sources fail open and remain native PF2e behavior. NelTempo never guesses a source from names, proximity, chat, or descriptions. See `docs/NELTEMPO_0.5.0_PF2E_TIMING_AUDIT.md` and `docs/NELTEMPO_0.5.0_TEST_PLAN.md`.

## Portrait dock layout

- The dock uses Actor portrait art rather than token artwork whenever an Actor portrait is available.
- During Initiative, Vanguard results move into the green left zone, unrolled characters remain centered, and Rearguard results move into the red right zone.
- Round, phase, Enemy DC, and GM controls are displayed in the compact bottom bar.
- The dock centres over the map area between the scene controls and Foundry's sidebar and never runs underneath the sidebar; it refits when the window is resized or the sidebar is collapsed. Vanguard and Rearguard take only the width their cards need, so Awaiting Roll keeps its room.
- Small screens: everything fits down to Foundry's own minimum of 1024×768. Below 860 px wide the three zones stack, with empty zones reduced to a single line.

### Side bar layout

Set **Initiative Layout** to **Side Bar** to replace the horizontal carousel with a vertical column of cutaway portraits on the left of the screen.

- The column has three sections: **Vanguard** on top, **Enemy** in the middle, **Rearguard** at the bottom.
- During Initiative a compact roll strip appears at the top: just the players still awaiting a roll (icon Roll button on each), the DC and skill fields, and icon-only Prompt / Next Phase / Undo / End buttons. As players roll they leave the strip and slide into the Vanguard or Rearguard section of the side bar.
- Once Vanguard begins only the side bar remains. Portraits in the acting phase slide about halfway out; the claimed combatant slides further with a gold frame; ended turns tuck back and grey out.
- Hover a portrait for its icon actions (End Turn, Delay, Reopen, GM placement edit). The acting combatant's actions stay visible.
- The footer has the round counter, countdown, and icon-only buttons: End Turn and Delay for the acting combatant, Next Phase, Undo, and a menu with the remaining GM tools.
- Drag the grip above the column to move it; double-click the grip to reset.
- Double-click any portrait to move the camera to that token (a GM viewing another scene is taken to the token's scene).
- Section colours: Vanguard green, Enemy red, Rearguard purple, Hazard amber.

### Phase banners, your-turn cue and portrait status

- **Phase banners:** when a phase starts, a brief full-width banner sweeps across the screen ("ROUND 2 · VANGUARD", "ENEMY PHASE"). If auto-advance skips an empty phase, only the phase that actually opens gets a banner. Turn it off per device with **Phase Banners**.
- **Your turn cue:** when a phase opens with one of a player's characters in it, that portrait glows until the turn is done, and a short sound plays once. **Your Turn Cue** (per device) chooses Glow and Sound, Glow only, or Off. The GM never gets the cue.
- **Portrait status** (world setting, on by default):
  - A slim **health bar** along the bottom of each portrait. The GM sees exact health for everyone, and players see exact health for the party. For enemies, players see whatever **Enemy Health for Players** allows: Vague (Unhurt, Hurt, Bloodied at half or less, Critical at a quarter or less), Hidden or Exact. A vague bar snaps to its tier, so it gives away nothing the label doesn't.
  - Up to four **condition icons** (with values, e.g. Frightened 2); more collapse into "+N".
  - A **reaction marker**: teal when the reaction is ready, grey once used. The owner or GM clicks it to mark the reaction spent. It comes back when that combatant's phase opens, which is their start of turn in NelTempo. PF2e itself doesn't track reactions.

### What players see

- Combatants hidden from the combat tracker are not shown to players at all.
- With PF2e's **Tokens Determine NPC Name Visibility** on, an NPC whose token name is not shown to players appears as **Unknown Creature** with its token art.
- Public chat cards use the same masked names.

### Hazard phase

Hazards and traps (PF2e actors of type **hazard**) act in their own **Hazard** phase after Rearguard, before the next round's Initiative. GM only, like the Enemy phase. The phase and its side bar section only exist in combats that have a hazard; without one, Rearguard leads straight to the next round. The GM's placement editor can move any combatant into or out of the Hazard phase. Whole Phase timing reports the Hazard phase total separately.

### Companions

A companion acts on its master's turn and never rolls initiative.

- **PF2e familiars** appear under their master's card automatically. PF2e keeps familiars out of the encounter (they act on the master's turn and PF2e runs their effects at the master's turn start and end), so this card is display only: click it to select the familiar's token, double-click to pan to it. If a familiar is added as a combatant anyway, it is linked to its master like any companion.
- Anything else (animal companions, eidolons, summons) the GM links by right-clicking its portrait → **Group** → **Companion of …**.
- The companion's smaller card sits under its master's in the side bar and slides out with it, only not as far. It's always in the master's section, including when the master Delays.
- Clicking the companion claims the master's turn; the master's End Turn ends the companion's too (each still gets its own PF2e end-of-turn processing).
- **Detach from group** in the same menu frees it; a detached familiar stays detached for that combat.

### Enemy squads

Several enemies can share one stacked card, e.g. "Goblin Warrior ×3" (players see "Unknown Creature ×3" when names are hidden).

- **Auto Squads** (world setting, off by default) stacks identical enemies (same creature) when NelTempo starts and at each Initiative. The GM menu's **Group identical enemies** does the same on demand.
- To build one by hand, select the squadmates' tokens, right-click the leader's portrait → **Group** → **Squad with selected tokens**. **Leave squad** pulls one member out to act alone; **Split squad** breaks it up.
- Clicking the squad selects every member's token for the GM. Claiming any member claims the squad; one End Turn ends every member, and start- and end-of-turn effects still run for each.
- A mini health bar per member runs along the card's bottom edge.
- Group changes take effect in the turn order from the next phase.

### Round 1 initiative skill

In the first round only, the initiative prompt pre-selects the skill that matches the character's PF2e exploration activity and says why ("Avoid Notice → Stealth"): Avoid Notice → Stealth, Search or Scout → Perception, Track → Survival. A skill the GM picked for everyone still wins. A roll made this way isn't remembered as the character's usual skill, so round 2 goes back to normal.

### Joining mid-round

A party member added after Initiative (or still unrolled when Vanguard starts) acts in **Rearguard** that round. A combatant added during the phase they belong to (e.g. enemy reinforcements during the Enemy phase) joins it straight away. The GM is told in a whisper and can right-click the portrait to move them.

### Whole Phase timing

With **Activation Timing Mode** set to **Whole phase**, each Vanguard, Enemy and Rearguard phase gets one stopwatch. It starts when the phase opens, stops when every turn in it is done (or the phase is left), and resumes if a turn is reopened. Empty phases are not timed. The running time shows in the acting section header of the side bar (and in the carousel phase bar).

At End Combat the chat card shows the fastest and slowest party phase (Vanguard/Rearguard) with who was in each, each player's total time in the party phases they took part in, the party total, and the Enemy phase total and average.

## Player workflow

- During Initiative, choose an available skill or Lore in the prompt, then roll through PF2e's normal modifier dialog.
- During Vanguard or Rearguard, click your portrait to claim the next turn (optional highlight) and to control that combatant’s canvas token.
- Client setting **Pan Camera When Activating Portrait** (default on) centers your camera on the token after activation.
- Complete your actions in any order, then click **End Turn** on your portrait.
- **End Turn** runs your PF2e end-of-turn effects (including persistent damage) once for that combatant.
- **Reopen Turn** is only available before native end processing completes; after End Turn, native effects are not reversed through NelTempo.
- A Vanguard character can use **Delay to Rearguard**.

## GM initiative / phase editor (0.3.0)

GMs can open **Edit Initiative Placement** on a portrait to:

- Correct placement **This Round** when lifecycle-safe (Vanguard, Enemy, Rearguard, Pending)
- **Queue** a placement for the **Next Round** (replace with confirmation, or cancel)
- Join the current Open phase (missing start boundary runs once) or move to a future phase without premature boundaries

Players cannot open the editor. Original initiative chat rolls are never edited. See `docs/SLICE_0_3_0_GM_INITIATIVE_EDITOR.md`.

## Portrait activation (0.3.1)

Clicking the portrait image region controls that combatant’s **exact** token on the current scene (local only). It works even when another token is already controlled, and does not require the combatant to be eligible to act. Off-scene tokens do not switch scenes. See `docs/SLICE_0_3_1_PORTRAIT_ACTIVATION.md`.

## Phase lifecycle (0.3.5)

When the GM advances into Vanguard, Enemy, or Rearguard:

1. The module snapshots the phase roster and runs native PF2e **start-of-turn** once per combatant.
2. Players act freely; each uses **End Turn** when done — that runs native PF2e **end-of-turn** once for that combatant.
3. When everyone is finished, the dock shows **Phase Complete**.
4. The GM advances (or uses automatic advance). Incomplete phases show a guard dialog: Return, Process Remaining, or Advance Without Processing.

See `docs/SLICE_0_3_5_PHASE_TURN_LIFECYCLE.md`.

## Condition timing (0.2.1)

When **Enforce Condition Timing** is on (default):

- **Grabbed** and **Restrained** block voluntary **Delay to Rearguard** during Vanguard.
- **Confused** combatants must End Turn before others in the same open phase (deterministic roster order).
- GMs can grant one-shot overrides (Allow Delay Once, Move to Rearguard, Resolve/Skip Priority, Reopen Confused, Resume Current Once, Clear Override).

Condition detection uses structured PF2e slugs only (`grabbed`, `restrained`, `confused`); failed reads fail open. See `docs/SLICE_0_2_1_CONDITION_TIMING.md`.

## Settings

| Setting | Scope | Default | Description |
| --- | --- | --- | --- |
| Portrait Size | Client | 72 | Base portrait height in the dock |
| Portrait Scale | Client | 100% | Visual scale of portrait art (50–100%); control hit targets stay usable |
| Phase Bar Scale | Client | 100% | Scale of the phase/status bar only (60–100%) |
| Phase Bar Layout | Client | Auto | Auto / Compact / Full; Auto chooses Compact when space or scale is constrained |
| Initiative Layout | World | Carousel | Carousel (horizontal dock) / Side Bar (vertical cutaway portraits, Vanguard / Enemy / Rearguard) |
| Initiative Layout (This Device) | Client | Use the GM's default | Lets each player or screen pick Carousel or Side Bar for themselves |
| Top Offset | Client | 8 | Default distance from the top of the window |
| Maximum Dock Width | Client | 62 | Max width as a percentage of the browser |
| Automatically Open Initiative Prompts | Client | true | Auto-open skill prompts when the GM prompts |
| Manage Raise a Shield / Parry | World | true | Expire at that creature’s next start-of-turn |
| Turn Lifecycle Automation | World | Native | Off / Reminders Only / Native PF2e Processing |
| Phase Lifecycle Summary | Client | GM Only | Optional phase-start summary chat |
| Guard Incomplete Phase | World | true | Dialog before advancing unfinished phases |
| Allow GM Advance Without Processing | World | true | Show emergency skip option |
| Auto-Advance Phases | World | Off | Checkbox: advance when every turn in the phase is done, or immediately when the phase has nobody in it. Replaces the old Off / Prompt / Automatic dropdown (worlds on Automatic are migrated to checked). |
| Enforce Condition Timing | World | true | Grabbed/Restrained delay block and Confused priority gate |
| Track Combat Activation Time | World | true | Observational activation timing and end-of-combat summary; never controls lifecycle |
| Activation Timing Mode | World | Individual | Individual activations, or Whole Phase: one stopwatch per phase with a phase-based end-of-combat summary |
| Show Live Activation Timer | Client | true | Show the locally ticking timer beneath the active portrait |
| NelTempo Debug Logging | Client | false | Concise state diagnostics in the browser console |

Legacy **Interface Scale** (whole-dock zoom) is migrated once into Portrait Scale and Phase Bar Scale, then hidden. The stored legacy value remains for rollback.

### Compact phase bar

- **GM Compact:** round, phase, ended count, one primary action (Next Phase / Prompt), overflow menu for End Remaining, Force Advance, Rearguard, Undo, End Combat.
- **Player Compact:** round, phase, and End Turn when exactly one eligible owned combatant can end.
- **GM right-click** a portrait to open the initiative/phase editor (left-click still selects the token).

### End Turn keybinding

Configure **NelTempo: End Current Turn** under Foundry Configure Controls. It is unbound by default and uses the normal End Turn authority path.

### Debug logging

When **NelTempo Debug Logging** is enabled, the console receives short events such as:

- `state-normalized`, `state-update-queued`, `state-update-started`, `state-update-complete`
- `state-update-stale`, `state-update-failed`
- `phase-change-requested`, `phase-change-complete`
- `undo-requested`, `undo-complete`
- `combatant-state-pruned`, `combat-ended-cleanup`

Logged fields are limited to shortened combat ids, phase slugs, revision numbers, combatant counts, pruned-entry counts, and reasons. Actor names, token names, full flags, and secrets are never logged.

## Raise a Shield / Parry

While NelTempo is active, newly created **Raise a Shield** and **Parry** effects are tracked and kept unlimited until that creature’s **next start-of-turn** (when their phase activates and actions refresh). They are not held until Enemy phase end.

This option can be disabled in Module Settings.

## Timing intentionally left native to PF2e

The module uses native personal turns for:

- Persistent damage
- Frightened reduction
- Recovery checks
- Fast healing and regeneration
- MAP reset
- Reaction refresh
- Start- and end-of-turn effects

The shared Initiative phase is for global round transitions, environmental changes, hazard escalation, progress clocks, and the next initiative checks.

## Development setup

```bash
cd C:\Dev\FoundryModules\DynamicInitiative
npm test
npm run pack
```

- Runtime entry: `scripts/main.js`
- State machine: `scripts/state.js`
- Persistence: `scripts/utils.js` (`saveState`, `safeCombatUpdate`)
- GM/player requests: `scripts/controller.js`
- Portrait dock UI: `scripts/ui.js` (entry point and event wiring), with
  `ui-shared.js` (helpers used by every view), `ui-carousel.js`, `ui-sidebar.js`,
  `ui-dialogs.js` (GM dialogs) and `ui-prompt.js` (initiative prompt). Views
  import only from `ui-shared.js`; `main.js` imports only from `ui.js`.

### End-to-end test

```bash
npm run test:e2e
```

Drives a real Foundry server with a GM and a player client (headless Chrome or
Edge over the DevTools protocol, no extra dependencies) through one full round
in the Side Bar layout:

- the player rolls through the prompt and PF2e's dialog
- claim, Delay, GM Undo and End Turn
- auto-advance through Enemy and Rearguard to round 2
- the player never sees hidden or unrevealed enemies
- the player gets the phase banners, the event hooks and their own turn glow
- portrait health, conditions and reactions, including vague enemy health and the reaction reset, in both layouts
- both layouts fit at 1024×768 and 1280×800
- End Combat closes the player's UI and posts the timing summary
- no NelTempo errors on either client

It runs in a throwaway data folder under your temp directory with its own copy
of the PF2e system and a fresh world, on port 30001, so your worlds and a
running Foundry are never touched. Screenshots go to `tests/e2e/artifacts/`.
Settings: `FOUNDRY_MAIN`, `FOUNDRY_DATA`, `E2E_PORT`, `E2E_BROWSER`,
`E2E_HEADFUL=1` (watch it) and `E2E_KEEP=1` (keep the sandbox).

## Package creation

```bash
npm run pack
```

Creates `dist/dynamic-initiative.zip` with `module.json` at the ZIP root, runtime scripts, styles, localization, README, and LICENSE. Excludes `.git`, `node_modules`, `tests`, and `dist` contents other than the archive itself.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Forced-deletion compatibility warnings | Should be gone in 0.1.5+. Confirm the loaded module version is 0.1.5 and hard-refresh clients. |
| Phase change does nothing | Only the primary active GM applies state mutations. Confirm a GM is active. |
| Initiative prompt missing on a player | Ensure the player owns the combatant and **Automatically Open Initiative Prompts** is on. |
| Stale combatant results after removal | 0.1.5 replaces the full module state object each write and prunes missing combatant ids. |
| Undo after removing a combatant | Undo restores gameplay fields but does not recreate deleted combatants. |

## Known third-party noise (not NelTempo)

Unrelated console errors observed during playtests should not be treated as NelTempo failures:

- Monk’s Combat Details — `CONFIG.statusEffects.find is not a function`
- Pathfinder 2e Action Macros — actor-sheet render errors
- Magnetic Shot / other item alterations — invalid alteration rules
- PF2e Sustain Reminder — deprecated `renderTemplate` usage
- ForgeVTT host scripts — `setProperty is not defined` in some host contexts

NelTempo fails independently and logs its own concise errors.

## GM macro API

`start` and `prompt` require a GM user. Non-GM callers are rejected locally (no socket emit). Authoritative dispatch still re-checks GM permission on the elected primary GM.

```js
game.dynamicInitiative.start();
game.dynamicInitiative.prompt();
game.dynamicInitiative.phase("vanguard");
game.dynamicInitiative.phase("enemy");
game.dynamicInitiative.phase("rearguard");
game.dynamicInitiative.phase("initiative");
game.dynamicInitiative.undo();
game.dynamicInitiative.end();
```

### Events for other modules

Every client (GM and players) fires these Foundry hooks as NelTempo's state changes, so other modules can react (camera moves, turn markers, cinematics) without reaching into NelTempo's internals:

| Hook | When |
| --- | --- |
| `neltempo.combatStarted` | NelTempo starts on a combat |
| `neltempo.roundStarted` | A new round begins (including round 1) |
| `neltempo.phaseStarted` | Initiative, Vanguard, Enemy or Rearguard starts |
| `neltempo.turnClaimed` | A combatant claims their turn |
| `neltempo.turnDelayed` | A combatant delays to Rearguard |
| `neltempo.turnEnded` | A combatant's turn is finished |
| `neltempo.combatEnded` | NelTempo ends or the combat is deleted |

```js
Hooks.on("neltempo.phaseStarted", ({ combatId, round, phase, combatantIds, ownedByViewer }) => {
  if (ownedByViewer) console.log(`My characters act in ${phase}, round ${round}`);
});
```

Each payload has `combatId`, `round` and `phase`. Turn hooks add `combatantId`, `actorId`, `tokenId` and `ownedByViewer`, and these are `null` for combatants the viewer isn't allowed to see. `phaseStarted` adds `combatantIds`, listing only the combatants this viewer can see. A client that loads mid-combat starts quietly and doesn't replay earlier events. The hooks are notifications only; use the macro API above to change anything.

### Package-socket trust note

Foundry’s `game.socket` package channel does not provide a separately authenticated sender User to receivers. NelTempo always stamps the local `userId` on outbound envelopes and ignores caller attempts to overwrite envelope fields, then re-validates the claimed user and permissions on the primary GM. A malicious client can still claim another user’s id on a raw socket emit; this release does not add socketlib or transport authentication.

## Documentation

- `docs/ARCHITECTURE.md` — state ownership, normalization, persistence
- `docs/SLICE_0_2_0_PHASE_LIFECYCLE.md` — phase lifecycle (0.2.0)
- `docs/SLICE_0_2_1_CONDITION_TIMING.md` — condition timing (0.2.1)
- `docs/SLICE_0_2_2_UI_LAYERING.md` — sheet layering and Delay badge cleanup (0.2.2)
- `docs/SLICE_0_3_0_GM_INITIATIVE_EDITOR.md` — GM initiative/phase editor (0.3.0)
- `docs/SLICE_0_3_0_TEST_PLAN.md` — 0.3.0 editor verification
- `docs/SLICE_0_3_1_PORTRAIT_ACTIVATION.md` — portrait token activation (0.3.1)
- `docs/SLICE_0_3_1_TEST_PLAN.md` — 0.3.1 activation verification
- `docs/MAINTENANCE_V14_STATE_REPAIR.md` — V14 repair notes
- `docs/NELTEMPO_0.6.0_TEST_PLAN.md` — activation timing runtime test plan
- `docs/RELEASE_NOTES_0.6.0.md` — 0.6.0 prerelease notes
- `docs/TEST_PLAN.md` — static, mocked, and runtime test plan
- `docs/SLICE_0_2_1_TEST_PLAN.md` — 0.2.1 timing verification
- `FORGE_INSTALL.md` — Forge and manual installation notes
- `PLAYTEST_CHECKLIST.md` — focused first-session validation checklist
- `CHANGELOG.md` — release history

## Current limitations

- NelTempo does not judge whether a player's chosen initiative skill is narratively appropriate.
- Opening initiative automation from every possible third-party module cannot be guaranteed.
- Minimum-opposition shield timing recognizes PF2e effects whose slug or name matches **Raise a Shield**.
- Friendly NPCs are classified as party-side if they have player ownership, party alliance, or friendly token disposition. Other NPCs are treated as enemies.
- Condition timing does not automate Confused target selection, Grapple duration, or Escape actions (see slice doc for deferred work).
- The module is designed to coexist with PF2e Workbench; first live-world tests should use a copied world or backup.
