/**
 * "Your turn" cue for players: when a phase opens with one of their
 * combatants in it, their portrait glows until that turn is done, and
 * (optionally) a short sound plays once. The GM never gets the cue.
 */

import { MODULE_ID, SETTINGS, TURN_CUES } from "./constants.js";
import { NELTEMPO_EVENTS } from "./events.js";
import { LIFECYCLE_STATUS, getCombatantLifecycleStatus, isLifecyclePhase } from "./lifecycle.js";

/** A core Foundry combat sound, so nothing extra ships with the module. */
export const TURN_CUE_SOUND = "sounds/combat/epic-turn-1hit.ogg";

export function turnCueMode() {
  try {
    const value = game.settings.get(MODULE_ID, SETTINGS.TURN_CUE);
    return Object.values(TURN_CUES).includes(value) ? value : TURN_CUES.GLOW_SOUND;
  } catch (_error) {
    return TURN_CUES.GLOW_SOUND;
  }
}

/**
 * Whether this client should glow a combatant's portrait: a player's own
 * combatant whose phase is open and whose turn isn't finished yet.
 */
export function shouldGlowYourTurn(combatant, state, {
  user = globalThis.game?.user,
  mode = turnCueMode(),
} = {}) {
  if (!combatant || !state || !user || user.isGM) return false;
  if (mode === TURN_CUES.OFF) return false;
  if (!isLifecyclePhase(state.phase) || !state.lifecycle) return false;
  const status = state.lifecycle.status;
  if (status && status !== LIFECYCLE_STATUS.OPEN) return false;
  const id = String(combatant.id);
  if (!state.lifecycle.roster?.map(String).includes(id)) return false;
  if (!combatant.actor?.testUserPermission?.(user, "OWNER")) return false;
  const life = getCombatantLifecycleStatus(state.lifecycle, id);
  return !life.resolvedForAdvancement && !life.delayed;
}

let lastSoundKey = null;

function onPhaseStarted(payload) {
  if (!payload?.ownedByViewer || game.user?.isGM) return;
  if (turnCueMode() !== TURN_CUES.GLOW_SOUND) return;
  // Once per phase, even if the hook repeats.
  const key = `${payload.combatId}:${payload.round}:${payload.phase}`;
  if (key === lastSoundKey) return;
  lastSoundKey = key;
  try {
    foundry.audio.AudioHelper.play({ src: TURN_CUE_SOUND, volume: 0.6, autoplay: true, loop: false, channel: "interface" }, false);
  } catch (error) {
    console.warn(`${MODULE_ID} | turn cue sound failed`, error);
  }
}

export function registerTurnCue() {
  Hooks.on(NELTEMPO_EVENTS.PHASE_STARTED, onPhaseStarted);
}
