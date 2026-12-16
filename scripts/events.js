/**
 * Client-side NelTempo events.
 *
 * Every client (GM and players) compares the NelTempo state it last saw with
 * the state in each combat update and fires local Foundry hooks for what
 * changed. Phase banners and the "your turn" cue listen to these, and other
 * modules can too:
 *
 *   Hooks.on("neltempo.phaseStarted", ({ combatId, round, phase }) => { ... });
 *
 * Payloads are sanitized: actor and token ids only for combatants this user is
 * allowed to see. These are notifications, not a way to change NelTempo state.
 */

import { MODULE_ID } from "./constants.js";
import { getCombatantLifecycleStatus } from "./lifecycle.js";

export const NELTEMPO_EVENTS = Object.freeze({
  COMBAT_STARTED: "neltempo.combatStarted",
  ROUND_STARTED: "neltempo.roundStarted",
  PHASE_STARTED: "neltempo.phaseStarted",
  TURN_CLAIMED: "neltempo.turnClaimed",
  TURN_DELAYED: "neltempo.turnDelayed",
  TURN_ENDED: "neltempo.turnEnded",
  COMBAT_ENDED: "neltempo.combatEnded",
});

/** The parts of NelTempo state that events are derived from. */
export function eventSnapshot(state) {
  if (!state) return null;
  const roster = Array.isArray(state.lifecycle?.roster) ? state.lifecycle.roster.map(String) : [];
  const ended = roster.filter((id) => getCombatantLifecycleStatus(state.lifecycle, id).resolvedForAdvancement);
  return {
    round: Number(state.round ?? 1) || 1,
    phase: state.phase ?? null,
    active: state.activeCombatantId ? String(state.activeCombatantId) : null,
    roster,
    ended,
    delayed: Object.keys(state.delayed ?? {}).filter((id) => state.delayed[id]),
  };
}

/**
 * What happened between two snapshots, in the order it should be announced.
 * `previous === undefined` means this client has never seen the combat (e.g.
 * it just loaded): nothing is announced, so a reload never replays banners.
 */
export function diffEvents(previous, next) {
  if (previous === undefined) return [];
  if (!previous && !next) return [];
  if (previous && !next) return [{ type: NELTEMPO_EVENTS.COMBAT_ENDED, round: previous.round, phase: previous.phase }];

  const events = [];
  if (!previous) events.push({ type: NELTEMPO_EVENTS.COMBAT_STARTED, round: next.round, phase: next.phase });
  const roundChanged = !previous || previous.round !== next.round;
  const phaseChanged = !previous || previous.phase !== next.phase;
  if (roundChanged) events.push({ type: NELTEMPO_EVENTS.ROUND_STARTED, round: next.round, phase: next.phase });
  if (roundChanged || phaseChanged) {
    events.push({ type: NELTEMPO_EVENTS.PHASE_STARTED, round: next.round, phase: next.phase, roster: [...next.roster] });
  }

  const before = previous ?? { ended: [], delayed: [], active: null };
  const samePhase = previous && !roundChanged && !phaseChanged;
  // A new phase starts with a fresh "ended" list; only count ends within one phase.
  if (samePhase) {
    for (const id of next.ended) {
      if (!before.ended.includes(id)) events.push({ type: NELTEMPO_EVENTS.TURN_ENDED, round: next.round, phase: next.phase, combatantId: id });
    }
  }
  for (const id of next.delayed) {
    if (!before.delayed.includes(id)) events.push({ type: NELTEMPO_EVENTS.TURN_DELAYED, round: next.round, phase: next.phase, combatantId: id });
  }
  if (next.active && next.active !== before.active) {
    events.push({ type: NELTEMPO_EVENTS.TURN_CLAIMED, round: next.round, phase: next.phase, combatantId: next.active });
  }
  return events;
}

function mayViewerSee(combatant) {
  try {
    if (!combatant) return false;
    if (game.user?.isGM) return true;
    return Boolean(combatant.visible ?? !combatant.hidden);
  } catch (_error) {
    return false;
  }
}

/** Public payload for one event, as other modules receive it. */
export function eventPayload(combat, event) {
  const combatant = event.combatantId ? combat?.combatants?.get?.(event.combatantId) ?? null : null;
  const visible = mayViewerSee(combatant);
  const payload = {
    combatId: combat?.id ?? null,
    round: event.round ?? null,
    phase: event.phase ?? null,
  };
  if (event.combatantId) {
    payload.combatantId = visible ? String(event.combatantId) : null;
    payload.actorId = visible && combatant?.actor?.id ? String(combatant.actor.id) : null;
    payload.tokenId = visible && combatant?.tokenId ? String(combatant.tokenId) : null;
    payload.ownedByViewer = Boolean(visible && combatant?.isOwner && !game.user?.isGM);
  }
  if (event.roster) {
    const ids = event.roster.filter((id) => mayViewerSee(combat?.combatants?.get?.(id)));
    payload.combatantIds = ids;
    payload.ownedByViewer = ids.some((id) => {
      const c = combat.combatants.get(id);
      return Boolean(c?.isOwner && !game.user?.isGM);
    });
  }
  return payload;
}

const seen = new Map();

/** Remember a combat's state without announcing anything (on load). */
export function primeCombatEvents(combat) {
  if (!combat?.id) return;
  seen.set(combat.id, eventSnapshot(combat.getFlag?.(MODULE_ID, "state") ?? null));
}

/** Compare this combat with what this client last saw and fire hooks for the differences. */
export function trackCombatEvents(combat, { deleted = false } = {}) {
  if (!combat?.id) return [];
  const previous = seen.has(combat.id) ? seen.get(combat.id) : undefined;
  const next = deleted ? null : eventSnapshot(combat.getFlag?.(MODULE_ID, "state") ?? null);
  if (deleted) seen.delete(combat.id);
  else seen.set(combat.id, next);
  const events = diffEvents(previous, next);
  for (const event of events) {
    try {
      Hooks.callAll(event.type, eventPayload(combat, event));
    } catch (error) {
      console.warn(`${MODULE_ID} | event hook failed`, event.type, error);
    }
  }
  return events;
}

export function resetCombatEventsForTests() {
  seen.clear();
}
