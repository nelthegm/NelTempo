/** Canonical current-round initiative placement selector. */

export const INITIATIVE_LANES = Object.freeze({
  VANGUARD: "vanguard",
  AWAITING: "pending",
  ENEMY: "enemy",
  REARGUARD: "rearguard",
  HAZARD: "hazard",
});

function currentRoundEntry(map, state, combatantId) {
  const entry = map?.[String(combatantId)] ?? null;
  if (!entry) return null;
  return Number(entry.round ?? 1) === Number(state?.round ?? 1) ? entry : null;
}

/**
 * Returns exactly Vanguard, Awaiting/Pending, Enemy, or Rearguard.
 * Missing/stale party results are Awaiting and never inferred failures.
 */
export function selectCombatantInitiativeLane(state, combatantId, side = "party") {
  const id = String(combatantId);
  // Companions and squad members always share their leader's lane (no chains).
  const link = state?.links?.[id];
  if (link?.leader && String(link.leader) !== id && !state.links?.[String(link.leader)]) {
    const leaderSide = ["party", "enemy", "hazard"].includes(link.side)
      ? link.side
      : link.kind === "squad" ? "enemy" : "party";
    return selectCombatantInitiativeLane(state, link.leader, leaderSide);
  }
  // Delay is a live transfer of the current turn, so it must override any
  // earlier GM placement for this round. Otherwise a combatant corrected into
  // Vanguard can be parked successfully but omitted from Rearguard's roster.
  if (state?.delayed?.[id]) return INITIATIVE_LANES.REARGUARD;
  const placement = currentRoundEntry(state?.placements, state, id);
  if (Object.values(INITIATIVE_LANES).includes(placement?.phase)) return placement.phase;
  if (side === "enemy") return INITIATIVE_LANES.ENEMY;
  if (side === "hazard") return INITIATIVE_LANES.HAZARD;
  const result = currentRoundEntry(state?.results, state, id);
  if (result?.phase === INITIATIVE_LANES.VANGUARD) return INITIATIVE_LANES.VANGUARD;
  if (result?.phase === INITIATIVE_LANES.REARGUARD) return INITIATIVE_LANES.REARGUARD;
  return INITIATIVE_LANES.AWAITING;
}
