/**
 * Companions and enemy squads: followers that act with a leader.
 *
 * state.links    { [followerId]: { leader, kind, side } }
 *   kind "companion" — a familiar/companion under its master's card
 *   kind "squad"     — an enemy stacked into its squad leader's card
 *   side             — the leader's side when linked (lane lookup needs it)
 * state.unlinked { [combatantId]: true } — the GM detached an automatic
 *   companion; don't re-link it.
 *
 * Pure state helpers only: this module is imported by state.js, so it must
 * not import state.js, utils.js or anything that does.
 */

export const LINK_KINDS = Object.freeze({
  COMPANION: "companion",
  SQUAD: "squad",
});

const SIDES = new Set(["party", "enemy", "hazard"]);

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

/** The resolved link for a follower, or null. Chains are never followed. */
export function linkFor(state, combatantId) {
  const id = String(combatantId ?? "");
  const link = state?.links?.[id];
  if (!link?.leader) return null;
  const leader = String(link.leader);
  if (leader === id || state.links?.[leader]) return null;
  const kind = link.kind === LINK_KINDS.SQUAD ? LINK_KINDS.SQUAD : LINK_KINDS.COMPANION;
  const side = SIDES.has(link.side) ? link.side : kind === LINK_KINDS.SQUAD ? "enemy" : "party";
  return { leader, kind, side };
}

export function isFollower(state, combatantId) {
  return Boolean(linkFor(state, combatantId));
}

/** The combatant whose card (and turn) this one belongs to. */
export function leaderOf(state, combatantId) {
  return linkFor(state, combatantId)?.leader ?? String(combatantId);
}

/** Followers of a leader, in link order. */
export function followersOf(state, leaderId, kind = null) {
  const leader = String(leaderId);
  return Object.keys(state?.links ?? {}).filter((id) => {
    const link = linkFor(state, id);
    return link && link.leader === leader && (!kind || link.kind === kind);
  });
}

/** Leader first, then its followers. */
export function groupIds(state, leaderId) {
  const leader = leaderOf(state, leaderId);
  return [leader, ...followersOf(state, leader)];
}

/**
 * Keep a phase roster's order but put every follower straight after its
 * leader, so a group acts (and is listed) together.
 */
export function orderFollowersAfterLeaders(ids, state) {
  const list = (ids ?? []).map(String);
  const present = new Set(list);
  const out = [];
  const placed = new Set();
  for (const id of list) {
    if (placed.has(id)) continue;
    const link = linkFor(state, id);
    if (link && present.has(link.leader)) continue; // emitted with its leader
    out.push(id);
    placed.add(id);
    for (const follower of followersOf(state, id)) {
      if (present.has(follower) && !placed.has(follower)) {
        out.push(follower);
        placed.add(follower);
      }
    }
  }
  return out;
}

/**
 * Normalize links against the combat's combatants. A squad whose leader left
 * the combat promotes its next member; a companion whose master left is freed.
 */
export function sanitizeLinks(sourceLinks, sourceUnlinked, idSet = null) {
  const has = (id) => !idSet || idSet.has(String(id));
  const raw = {};
  for (const [id, link] of Object.entries(sourceLinks ?? {})) {
    if (!link || typeof link !== "object" || !link.leader || !has(id)) continue;
    if (String(link.leader) === String(id)) continue;
    const kind = link.kind === LINK_KINDS.SQUAD ? LINK_KINDS.SQUAD : LINK_KINDS.COMPANION;
    const side = SIDES.has(link.side) ? link.side : kind === LINK_KINDS.SQUAD ? "enemy" : "party";
    raw[String(id)] = { leader: String(link.leader), kind, side };
  }

  // Promote a new squad leader when the old one is gone.
  const orphanedSquads = new Map();
  for (const [id, link] of Object.entries(raw)) {
    if (has(link.leader)) continue;
    if (link.kind === LINK_KINDS.SQUAD) {
      if (!orphanedSquads.has(link.leader)) orphanedSquads.set(link.leader, []);
      orphanedSquads.get(link.leader).push(id);
    }
    delete raw[id];
  }
  for (const members of orphanedSquads.values()) {
    const [leader, ...rest] = members;
    for (const id of rest) raw[id] = { leader, kind: LINK_KINDS.SQUAD, side: "enemy" };
  }

  // No chains: a follower can't lead.
  for (const [id, link] of Object.entries(raw)) {
    if (raw[link.leader]) delete raw[id];
  }

  const unlinked = {};
  for (const [id, value] of Object.entries(sourceUnlinked ?? {})) {
    if (value && has(id)) unlinked[String(id)] = true;
  }
  return { links: raw, unlinked };
}

/** Link a companion under its master. */
export function withCompanionLink(state, companionId, masterId) {
  const next = clone(state);
  const id = String(companionId);
  const master = leaderOf(next, masterId);
  if (id === master) return next;
  next.links ??= {};
  // Anything that followed the companion now follows the master.
  for (const [followerId, link] of Object.entries(next.links)) {
    if (String(link?.leader) === id) next.links[followerId] = { ...link, leader: master };
  }
  next.links[id] = { leader: master, kind: LINK_KINDS.COMPANION, side: "party" };
  if (next.unlinked) delete next.unlinked[id];
  return next;
}

/** Make one squad from several enemies; the first id leads. */
export function withSquad(state, memberIds, leaderId = null) {
  const next = clone(state);
  const members = [...new Set((memberIds ?? []).map(String))];
  if (members.length < 2) return next;
  const leader = String(leaderId ?? members[0]);
  next.links ??= {};
  // Members may already be in squads: fold those squads into this one.
  const absorbed = new Set(members);
  for (const id of members) for (const follower of followersOf(state, id, LINK_KINDS.SQUAD)) absorbed.add(follower);
  for (const id of members) {
    const prior = linkFor(state, id);
    if (prior?.kind === LINK_KINDS.SQUAD) {
      absorbed.add(prior.leader);
      for (const follower of followersOf(state, prior.leader, LINK_KINDS.SQUAD)) absorbed.add(follower);
    }
  }
  delete next.links[leader];
  for (const id of absorbed) {
    if (id === leader) continue;
    next.links[id] = { leader, kind: LINK_KINDS.SQUAD, side: "enemy" };
  }
  return next;
}

/**
 * Detach one combatant. A follower leaves its group; a squad leader hands the
 * squad to its next member; a master keeps its companions (they're detached
 * separately). Detaching a companion stops it being re-linked automatically.
 */
export function withoutLink(state, combatantId) {
  const next = clone(state);
  const id = String(combatantId);
  next.links ??= {};
  const link = linkFor(state, id);
  if (link) {
    delete next.links[id];
    if (link.kind === LINK_KINDS.COMPANION) {
      next.unlinked ??= {};
      next.unlinked[id] = true;
    }
    return next;
  }
  const squad = followersOf(state, id, LINK_KINDS.SQUAD);
  if (squad.length) {
    const [newLeader, ...rest] = squad;
    delete next.links[newLeader];
    for (const follower of rest) next.links[follower] = { leader: newLeader, kind: LINK_KINDS.SQUAD, side: "enemy" };
  }
  return next;
}

/** Break a whole squad up into individual enemies. */
export function withoutSquad(state, leaderId) {
  const next = clone(state);
  const leader = leaderOf(state, leaderId);
  for (const follower of followersOf(state, leader, LINK_KINDS.SQUAD)) delete next.links[follower];
  return next;
}
