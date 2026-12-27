# Changelog

## 0.7.4

- In NelSuite's compact layout the side bar's cards are lower and closer together, and the list ends
  above the player list.

## 0.7.3

- Fixed: Delay did nothing on a turn nobody had claimed. It works like End Turn there, and whoever is
  acting stays the active one.
- When a request is refused, the player who made it is told why. Before, only the GM saw it.
- Fixed: condition icons on the side bar's cards were cut into triangles.
- Fixed: a side bar moved in NelSuite's Edit Mode came back lower after a reload.

## 0.7.2

- The combat list moves clear of NelChat's panel, until you drag the list somewhere yourself.
  A list too long for the space beside the panel gets shorter and scrolls.
- With a list that long, the side that is up scrolls into view when the phase changes.
- Fixed: someone placed without a roll showed "null" as their result, in the side bar and the dock.
- The GM's start button sits below NelTime's dial instead of behind it.
- Less work on every token selection and actor change outside NelTempo combats.

## 0.7.1

- End Turn checks for outstanding sustained spells on the requesting client
  before sending the normal GM request. This is optional when NelAction is absent.

## 0.7.0 (RC1)

- **Hazard phase:** hazards and traps act in their own phase after Rearguard, with an amber side bar section, a "HAZARDS" banner and their own total in Whole Phase timing. Skipped entirely in combats without hazards.
- **Companions:** a character's PF2e familiar is shown under its master automatically (PF2e keeps familiars out of the encounter, so this card is display only); the GM can link any party combatant, such as an animal companion or eidolon, from the portrait menu. Companions don't roll, sit in a smaller card under their master that slides out less far, share the master's lane (including Delay), and end their turn with the master.
- **Enemy squads:** identical enemies can stack into one "×N" card (new **Auto Squads** setting, a **Group identical enemies** GM menu action, or by hand from selected tokens). Claiming any member claims the squad, one End Turn ends every member, and each member still gets its own start/end-of-turn processing. Members can leave or the squad can be split.
- **Round 1 initiative skill:** the prompt pre-selects the skill for the character's exploration activity (Avoid Notice → Stealth, Search/Scout → Perception, Track → Survival) and says why. Round 1 only; such a roll isn't remembered as the character's usual skill.

- **Phase banners:** a brief full-width banner ("VANGUARD", "ENEMY PHASE") on every client when a phase starts; only the phase that actually opens shows when auto-advance skips empty ones. Per-device **Phase Banners** setting.
- **Your turn cue:** a player's own portrait glows while their phase is open and their turn isn't done, with a short core Foundry sound once per phase. Per-device **Your Turn Cue** setting (Glow and Sound / Glow only / Off); never for the GM.
- **Portrait status:** health bars, condition icons and a reaction marker on side bar and carousel portraits. New **Enemy Health for Players** setting (Vague / Hidden / Exact); party health and the GM's view are always exact. The reaction marker is NelTempo's own: the owner or GM marks it used, and it resets when the combatant's phase opens.
- **Events for other modules:** `neltempo.combatStarted`, `roundStarted`, `phaseStarted`, `turnClaimed`, `turnDelayed`, `turnEnded` and `combatEnded` hooks fire on every client, with payloads that respect what the viewer may see.
- Portraits now refresh when an actor's health or conditions change.

- **Per-device layout:** a new client setting, **Initiative Layout (This Device)**, lets each player or screen choose Carousel or Side Bar; "Use the GM's default" follows the world setting.
- **Fits the map area:** the dock centres between the scene controls and Foundry's sidebar instead of on the whole window, so it no longer runs under the sidebar at 1280–1600 px wide, and it refits on window resize and sidebar collapse. During Initiative, Vanguard and Rearguard take only the width their cards need so Awaiting Roll cards are no longer squeezed.
- **Small screens:** verified at Foundry's minimum of 1024×768 and at 1280×800. At 1024 px the three zones stay side by side (the panel was 589 px tall before; it's about 200 px now). Below 860 px they stack, with empty zones reduced to one line.
- The Undo notice names the combatant ("Undid: Delay Valeros to rearguard") instead of showing its ID.
- **End-to-end test (`npm run test:e2e`):** drives a real Foundry server with a GM and a player client through a full round, plus small-screen layout checks, in a throwaway data folder with its own PF2e copy.
- `scripts/ui.js` is split into `ui-shared`, `ui-carousel`, `ui-sidebar`, `ui-dialogs` and `ui-prompt` modules; `ui.js` remains the entry point.
- Manifest marks Foundry 14.371 and PF2e 8.7.2 as verified; the README has a support policy.
- The package test no longer prints `tar: Cannot connect to C:` noise on Windows.

- The module ID stays `nel-dynamic-initiative` permanently (decided for 1.0); only the title is NelTempo. No migration is needed.
- **Player visibility:** combatants hidden from the tracker are left out of the dock and side bar for players (and out of their progress counts). When PF2e's "Tokens Determine NPC Name Visibility" hides a name, players see "Unknown Creature" with the token's art instead of the actor portrait. Public chat (start-of-turn summaries, timing cards) uses the same masked names; lines about hidden combatants go to the GM only.
- **Mid-round arrivals:** a party member added after Initiative, or still unrolled when Vanguard starts, is placed in Rearguard for the round instead of silently not acting. Anyone whose lane is the phase in progress (e.g. enemy reinforcements during the Enemy phase) joins it immediately; hidden ones wait for the next roster. The GM gets a whisper and can right-click to move them.
- **In-place rendering:** the dock and side bar are patched instead of rebuilt on every hook. Unchanged cards keep their elements, images and hover state; identical renders touch nothing; broken portrait URLs are not re-requested. Settings changes still rebuild.
- **Localization:** remaining hard-coded English (portrait status text, zone labels, phase bar, the Initiative Check dialog, chat headings, timing summary cards, durations and five settings) moved to `lang/en.json`. Skill names come from PF2e's own translations.
- Side bar: Enemy is now red and Rearguard purple.
- Double-click a portrait (side bar or carousel) to move the camera to its token; a GM on another scene is taken to the token's scene.
- Replaces the Off / Prompt / Automatic auto-advance dropdown with an **Auto-Advance Phases** checkbox. It advances when every turn in the phase is done and also skips phases with nobody in them (e.g. an empty Vanguard), chaining up to the next round's Initiative. Worlds set to Automatic are migrated to checked; Prompt mode is retired.
- Adds **Activation Timing Mode**: Individual (existing behaviour) or Whole Phase. Whole Phase times each phase from open until its last turn ends, records who took part, and posts a summary at End Combat: fastest and slowest party phase with participants, per-player time in active phases, party total, and Enemy phase total and average.
- Adds an **Initiative Layout** world setting with a new **Side Bar** layout: a vertical column of cutaway portraits split into Vanguard, Enemy, and Rearguard sections.
- During Initiative the staging panel stays, and rolled players are sorted into the side bar; from Vanguard on only the side bar is shown.
- Portraits in the acting phase slide halfway out, the claimed combatant slides further with a gold frame, and ended turns tuck back and dim; positions animate between updates.
- Adds icon-only side bar controls: per-portrait End Turn / Delay / Reopen / placement edit, and a footer with round counter, countdown, End Turn, Delay, Next Phase, Undo, and a GM overflow menu.
- The side bar is draggable (position saved per client) and defaults to just right of Foundry's scene controls.
- In Side Bar mode the Initiative panel is now a compact roll strip styled like the side bar: only Awaiting Roll cutaway cards with icon Roll buttons, the DC and skill fields, and icon-only Prompt / Next Phase / Undo / End buttons. The redundant Vanguard and Rearguard zones are gone because rolled players sort straight into the side bar.

## 0.6.0

- Adds observational real-world timing for canonical NelTempo activation sessions.
- Starts timing only when a PC or NPC is claimed through the existing activation workflow; phase entry, portrait token selection, reactions, Ready, and placement do not start it.
- Pauses timing on Delay and resumes as a new session when the same actual turn is claimed in Rearguard, without changing one-Start/one-End lifecycle behavior.
- Finalizes timers idempotently on successful End Turn, administrative resolution, lane removal, phase leave, tracking disable, and combat end.
- Adds a single client-local one-second dock ticker with accessible duration text and no per-second document persistence.
- Adds one primary-GM public end-of-combat timing summary with safe labels, session totals, averages, and a grand total.
- Migrates durable combat state from schema 9 to schema 10 with empty timing records while preserving lifecycle and source-linked timing.
- Adds 45 focused activation-timing scenarios and a Foundry/PF2e manual test plan.
- Fixes concurrent initiative submissions overwriting each other when players roll at the same time (mutation queue no longer nests mid-await).
- Allows free portrait activation switching: clicking another eligible portrait pauses the prior timer and activates the new combatant without ending their turn.
- Fixes End Combat leaving the portrait dock stuck (shield cleanup no longer deadlocks the mutation queue; dock teardown hardened against remount races).
- Adds GM-only `game.dynamicInitiative.toggleActivationTimer()` for out-of-turn / pause-resume observational timing without claiming a turn.
- Manifest prepared for `v0.6.0-rc4`.

## 0.5.0

- Adds a narrow source-linked timing bridge for finite PF2e Effects with a unique structured origin and source-turn expiry.
- Anchors supported expiry to the source combatant's existing actual Start/End lifecycle, never phase entry, phase exit, round increment, administrative movement, reaction, or readied action.
- Adds durable exactly-once state, interrupted-processing Review recovery, native removal reconciliation, combatant removal/defeat fail-open handling, and primary-GM authority.
- Keeps standard Grabbed, Restrained, Grapple, and monster Grab native when PF2e supplies no unique structured origin.
- Extends the GM Lifecycle Inspector with privacy-safe source-linked status.
- Adds 57 focused compatibility scenarios plus a PF2e 8.4.0 audit, RC1 manual runtime plan, and release notes.
- Preserves all accepted 0.4.0 lifecycle, Delay, Awaiting Roll, recovery, authority, confirmation, and Confused behavior.
- Promoted directly to stable `v0.5.0` after automated validation; no live Foundry/Forge runtime acceptance is claimed.

## 0.4.0

- Fixes unresolved current-round player initiative so portraits render in **Awaiting Roll**, never as an inferred Rearguard failure.
- Makes current-round results authoritative across round reset, reload, player rolls, and GM corrections.
- Adds GM-only right-click **NelTempo Combatant Controls** for explicit start/end processing, administrative Complete/Skipped/Review state, phase correction, and lifecycle inspection.
- Records claimed versus processed lifecycle boundaries so administrative completion remains distinct from PF2e processing.
- Reopens turn workflow without undoing PF2e mechanics or allowing an already-settled boundary to replay.
- Exposes Retry only for adapter failures known to occur before native PF2e invocation; ambiguous throws/interruption remain Review.
- Separates initiative/phase correction from Start Turn, End Turn, and Mark Skipped actions.
- Delaying to Rearguard now preserves the current open turn instead of treating the combatant as already finished.
- A delayed combatant resumes the same turn in Rearguard without duplicate PF2e Start Turn processing.
- Delaying does not invoke PF2e End Turn.
- Repaired phase/recovery confirmation paths that could fail on an undefined dialog helper.
- Fixes a delayed combatant being omitted from Rearguard when an earlier
  current-round GM placement still pointed to Vanguard.
- Runtime acceptance passed on Foundry 14.365, PF2e 8.4.0, and Forge VTT; promoted to stable `v0.4.0`.

## 0.3.6

- Unifies portrait, phase-header, and Advance Phase completion on one lifecycle end-boundary selector.
- Fixes contradictory “Ended 2/2” vs “have not ended their turn” when legacy mark-ended left `endStatus` pending.
- **Guard Incomplete Phase = Off** advances immediately: pending ends become Skipped (no native `onEndTurn`).
- **Guard Incomplete Phase = On** opens the actionable dialog (Return / Process Remaining / Advance Without Processing); never warn-only.
- Portrait GM checkmark routes through End Turn (native once), not a silent mark-ended flag.
- Dialog-render failure still offers a GM force-advance fallback.
- Runtime acceptance passed on Foundry 14.365 and PF2e 8.4.0; promoted to stable `v0.3.6`.

## 0.3.5

- Phase activation remains the start-of-turn boundary for every eligible combatant in Vanguard, Enemy, or Rearguard.
- **End Turn** now runs that combatant’s native PF2e end-of-turn once (persistent damage, recovery checks, end-duration effects, etc.).
- Phase advance no longer silently processes remaining end-of-turn effects; GMs get Return / Process Remaining / Advance Without Processing.
- Raise a Shield and Parry managed by NelTempo expire at that creature’s start-of-turn (phase activation), not at Enemy phase end.
- Added Turn Lifecycle Automation, Phase Lifecycle Summary, Guard Incomplete Phase, and Allow GM Advance Without Processing settings.
- Portrait lifecycle status pips (pending / ready / ended / review / skipped).
- Public `neltempo.*` lifecycle hooks (sanitized presentation notifications).
- Safe mid-combat migration from 0.3.4 without retroactive effect processing.
- Schema 6.
- Runtime acceptance passed on Foundry 14.365 and PF2e 8.4.0; promoted to stable `v0.3.5`.

## 0.3.4

- Separated Portrait Scale and Phase Bar Scale so shrinking portraits no longer shrinks phase-bar and portrait control hit targets.
- Added Phase Bar Layout (Auto / Compact / Full) with a compact GM primary action and overflow menu for uncommon controls.
- Player phase bar shows End Turn for an eligible owned combatant without GM recovery controls.
- GM right-click on a portrait opens the initiative/phase placement editor; left-click still selects/controls the token.
- Added optional unbound Foundry keybinding “NelTempo: End Current Turn”.
- Migrates legacy Interface Scale into the new scale settings once per client; the legacy key remains for rollback and is hidden from the settings UI.
- Includes GM request authority and socket-envelope hardening from the 0.3.3 development cycle.
- Runtime accepted on Foundry 14.365 and PF2e 8.4.0.
- No combat lifecycle, authority, socket, countdown, or timing behavior changes beyond the presentation and authority hardening already shipped.

## 0.3.3

- Added authoritative GM checks for starting Dynamic Initiative and prompting initiative.
- Hardened NelTempo request envelopes so caller data cannot overwrite the current user identity.
- Added local permission checks to the exposed start and prompt API.
- No combat lifecycle or UI behavior changed.
- Foundry package sockets still do not expose an independently authenticated sender User; receivers continue to resolve the client-claimed `userId` and re-check permissions authoritatively.

## 0.3.2

- Dynamic Initiative start instructions are now visible only to GMs.
- Added a client-local NelTempo interface scale from 50% to 100%.
- Added optional public encounter countdowns configured and edited by the GM.
- Added a client-local indicator for the currently controlled combatant token.
- Active and Ready turn states remain separate from token control.
- Runtime accepted on Foundry 14.365 and PF2e 8.4.0.

## 0.3.1

- Portrait clicks activate the combatant’s exact canvas token locally, releasing the user’s other controlled tokens first.
- Client setting **Pan Camera When Activating Portrait** (default on) smoothly pans to the token center after control.
- Activation works regardless of claim/End Turn eligibility; off-scene tokens do not switch scenes or clear control.
- Documentation: `docs/SLICE_0_3_1_PORTRAIT_ACTIVATION.md`, `docs/SLICE_0_3_1_TEST_PLAN.md`.

## 0.3.0

- Added GM-only **Edit Initiative Placement** DialogV2 (This Round / Next Round).
- Current-round corrections follow a lifecycle-safe matrix; unsafe options explain why and offer Next Round.
- Durable next-round placement queue (replace with confirmation, cancel, consume once on round transition).
- Current-phase join processes only the missing start boundary; corrections never create a new `phaseInstanceId` alone.
- Original initiative ChatMessages are preserved; placement audit records GM corrections separately (schema 4).
- Documentation: `docs/SLICE_0_3_0_GM_INITIATIVE_EDITOR.md`, `docs/SLICE_0_3_0_TEST_PLAN.md`.

## 0.2.2

- Persistent dock/launcher now use Foundry’s interface-layer z-index (`--z-index-app`, fallback 30) so Actor, NPC, Item, Journal, DialogV2, and other application windows render above NelTempo.
- Removed the large Delay Blocked portrait overlay; Delay remains disabled with tooltip / `aria-disabled` and authoritative rejection.
- Preserved compact Must Act First, Waiting for Confused Turn, and GM override indicators.
- Documentation: `docs/SLICE_0_2_2_UI_LAYERING.md`.

## 0.2.1

- Rebranded display name to **NelTempo** (formerly Dynamic Initiative); module id `nel-dynamic-initiative` unchanged.
- Added PF2e condition timing for **Grabbed**, **Restrained**, and **Confused** via structured slug adapter (`scripts/pf2e-condition-adapter.js`); fail-open when APIs unavailable.
- **Grabbed** and **Restrained** block voluntary Delay to Rearguard during open Vanguard lifecycle.
- **Confused** priority gate: Confused roster combatants must End Turn in deterministic order (roster → combatant id) before others.
- Timing state under `lifecycle.timing` with audit trail, badges, and mid-phase condition reconciliation.
- GM overrides: Allow Delay Once, Move to Rearguard, Resolve/Skip Priority, Reopen Confused Turn, Resume Current Once, Clear Override.
- World setting **Enforce Condition Timing** (default on; no migration write).
- Player Reopen blocked for Confused-resolved turns; GM uses dedicated override path.
- Documentation: `docs/SLICE_0_2_1_CONDITION_TIMING.md`, `docs/SLICE_0_2_1_TEST_PLAN.md`.

## 0.2.0

- Added formal phase lifecycle for Vanguard, Enemy, and Rearguard with durable `lifecycle` state (schema 3).
- Native PF2e start-of-turn processing runs once per roster combatant when a phase opens (`CombatantPF2e.onStartTurn` via lifecycle adapter).
- Native PF2e end-of-turn processing (including persistent damage) runs once when leaving a phase (`onEndTurn`).
- **End Turn** on carousel portraits marks completion only; **Reopen Turn** is available before phase end.
- Phase progress UI (`Ended X / Y`, Phase Complete) and GM controls: End Remaining Turns, Advance Phase, Force Advance, lifecycle recovery.
- World setting **Advance Completed Phases Automatically** (`off` | `prompt` | `automatic`, default off).
- Reload-safe interrupted recovery; multi-GM authority unchanged; Undo warns when crossing completed phase-end boundaries (state only).
- `combat.turn` updates suppress native turn events so lifecycle is not duplicated.

## 0.1.5

- Replaced legacy Foundry `"-=key"` combat-flag deletion with atomic complete replacement of the module-owned state object using V14 `_replace` / `ForcedReplacement`.
- Added cohesive state normalization that prunes stale combatant ids and keeps only plain serializable data.
- Serialized combat state mutations through a per-combat queue to avoid overlapping writes from rapid UI clicks.
- Added a lightweight `revision` counter incremented only on successful state writes.
- Undo restores gameplay state after normalizing against combatants still in the encounter.
- Moved **Dynamic Initiative Debug Logging** to a client-scoped setting (default off) with concise structured diagnostics.
- Added architecture, maintenance, and test-plan documentation; expanded automated tests.

## 0.1.4

- Replaced the opaque dock shell with a transparent portrait staging layout.
- Removed the top Dynamic Initiative title/header bar and moved round, phase, and DC information into the bottom control bar.
- Split the Initiative phase into green Vanguard, central Awaiting Roll, and red Rearguard zones.
- Initiative portraits now move to the left or right zone immediately after their result synchronizes.
- Added a player notification stating the rolled total and Vanguard/Rearguard placement.
- Renamed the GM dropdown label from Suggested to Skill.
- Changed carousel imagery to prefer the Actor portrait instead of token artwork.

## 0.1.3

- Fixed round-transition state maps not actually clearing because Foundry merges nested flag objects.
- Initiative results, acted states, and delays now reset cleanly at the start of every round.
- Native party initiative values are cleared when a new Dynamic Initiative round begins.
- Initiative prompt sockets now tolerate document-sync timing differences between GM and player clients.
- Initiative results now record their round, preventing legacy results from blocking later prompts.

## 0.1.0 — Initial playtest build

- Added four-phase Dynamic Initiative state machine.
- Added top-center portrait dock with draggable client-side placement.
- Added player-selected PF2e initiative skill prompts with remembered skills.
- Added editable Enemy Initiative DC and automatic Vanguard/Rearguard classification.
- Added free-order portrait activation for PCs and enemies.
- Added Delay to Rearguard, native turn activation, acted-state correction, and Undo.
- Added minimum-opposition Raise a Shield timing.
- Added GM macro API and Combat Tracker launcher.

## 0.1.1 — First live-world fixes

- Hid Foundry's native Encounter Tracker while Dynamic Initiative is active.
- Closed the Dynamic Initiative skill prompt before opening PF2e's modifier dialog.
- Changed the GM phase button to advance automatically: Initiative → Vanguard → Enemy → Rearguard → Initiative.
- Added canvas-token highlighting when a portrait is hovered.
- Added a live actor scan so Raise a Shield reliably expires when Enemy changes to Rearguard.
- Expanded Raised Shield effect-name compatibility.

## 0.1.2 — Combat tracker compatibility

- Prevented Dynamic Initiative state and turn updates from rendering the hidden native Combat Tracker.
- Added a guarded compatibility path for Monk's Combat Details 14.02 when its tracker hook throws on `CONFIG.statusEffects.find`.
- Stopped mirroring Dynamic Initiative results into native initiative values because the hidden tracker does not use them.
- Ensured round transitions can finish and the next Initiative prompt can broadcast even when a third-party tracker hook fails.
