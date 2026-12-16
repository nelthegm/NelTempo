/**
 * Combat-aware group helpers: automatic familiar links and finding identical
 * enemies. Kept apart from groups.js so state.js can import the pure helpers
 * without pulling in utils.js.
 */
import { LINK_KINDS, followersOf, linkFor } from "./groups.js";
import { combatantSide, isUnavailable } from "./utils.js";

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

/** PF2e familiars know their master; find the master's combatant. */
export function familiarMasterCombatantId(combat, combatant) {
  const actor = combatant?.actor;
  if (actor?.type !== "familiar") return null;
  let masterId = null;
  try {
    masterId = actor.master?.id ?? actor.system?.master?.id ?? null;
  } catch (_error) {
    masterId = actor.system?.master?.id ?? null;
  }
  if (!masterId) return null;
  const match = [...(combat?.combatants ?? [])].find(
    (candidate) => candidate?.id !== combatant.id && (candidate.actor?.id === masterId || candidate.actorId === masterId),
  );
  return match?.id ?? null;
}

/**
 * Link every familiar to its master unless the GM detached it.
 * @returns {{state: object, linked: string[]}}
 */
export function withAutoCompanionLinks(combat, state) {
  let next = state;
  const linked = [];
  for (const combatant of combat?.combatants ?? []) {
    const id = combatant?.id;
    if (!id || state?.links?.[id] || state?.unlinked?.[id]) continue;
    const master = familiarMasterCombatantId(combat, combatant);
    if (!master || linkFor(next, master)) continue;
    if (next === state) next = clone(state);
    next.links ??= {};
    next.links[id] = { leader: master, kind: LINK_KINDS.COMPANION, side: "party" };
    linked.push(id);
  }
  return { state: next, linked };
}

/** Key for "identical" enemies: same base actor, else same name. */
function sameEnemyKey(combatant) {
  return combatant.actorId ?? combatant.actor?.id ?? combatant.name ?? null;
}

/**
 * Groups of two or more identical enemies that aren't in a squad yet.
 * Existing squads are extended with new identical arrivals.
 * @returns {string[][]} each list leader-first
 */
export function identicalEnemyGroups(combat, state) {
  const byKey = new Map();
  for (const combatant of combat?.combatants ?? []) {
    if (!combatant?.id || isUnavailable(combatant) || combatantSide(combatant) !== "enemy") continue;
    const link = linkFor(state, combatant.id);
    if (link?.kind === LINK_KINDS.COMPANION) continue;
    const key = sameEnemyKey(combatant);
    if (!key) continue;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(combatant.id);
  }
  const groups = [];
  for (const ids of byKey.values()) {
    if (ids.length < 2) continue;
    // Keep an existing squad leader in charge.
    const leader = ids.find((id) => !linkFor(state, id) && followersOf(state, id, LINK_KINDS.SQUAD).length)
      ?? ids.find((id) => !linkFor(state, id))
      ?? ids[0];
    const ordered = [leader, ...ids.filter((id) => id !== leader)];
    const unchanged = ordered.slice(1).every((id) => linkFor(state, id)?.leader === leader);
    if (!unchanged) groups.push(ordered);
  }
  return groups;
}
