/**
 * Pure phase-lifecycle state helpers for NelTempo (formerly Dynamic Initiative).
 * No Foundry/PF2e document access; safe for unit tests.
 * Intentionally does not import state.js (avoids circular deps).
 */

import { createTiming, normalizeTiming } from "./timing.js";

export const LIFECYCLE_STATUS = Object.freeze({
  PREPARING: "preparing",
  STARTING: "starting",
  OPEN: "open",
  COMPLETE: "complete",
  ENDING: "ending",
  ENDED: "ended",
  INTERRUPTED: "interrupted",
  ERROR: "error",
});

export const BOUNDARY_STATUS = Object.freeze({
  PENDING: "pending",
  PROCESSING: "processing",
  COMPLETED: "completed",
  SKIPPED: "skipped",
  FAILED: "failed",
  INTERRUPTED: "interrupted",
});

export const TURN_ADMIN_STATUS = Object.freeze({
  COMPLETE: "complete",
  SKIPPED: "skipped",
  REVIEW: "review",
});

export const TURN_WORKFLOW_STATUS = Object.freeze({
  PENDING: "pending",
  ACTIVE: "active",
  DELAYED: "delayed",
  COMPLETED: "completed",
  SKIPPED: "skipped",
  REVIEW: "review",
});

const PHASES = Object.freeze({
  INITIATIVE: "initiative",
  VANGUARD: "vanguard",
  ENEMY: "enemy",
  REARGUARD: "rearguard",
  HAZARD: "hazard",
});

const PHASE_ORDER = Object.freeze([
  PHASES.INITIATIVE,
  PHASES.VANGUARD,
  PHASES.ENEMY,
  PHASES.REARGUARD,
  PHASES.HAZARD,
]);

/** Phases that run start/end turn lifecycle for a roster. */
export const LIFECYCLE_PHASES = Object.freeze([PHASES.VANGUARD, PHASES.ENEMY, PHASES.REARGUARD, PHASES.HAZARD]);

export function isLifecyclePhase(phase) {
  return LIFECYCLE_PHASES.includes(phase);
}

function cloneState(state) {
  return structuredClone(state);
}

export function createPhaseInstanceId() {
  if (typeof foundry !== "undefined" && foundry?.utils?.randomID) {
    return foundry.utils.randomID();
  }
  return `ph${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

function emptyBoundaryBlock(status = BOUNDARY_STATUS.PENDING) {
  return {
    status,
    startedAt: null,
    completedAt: null,
    processedCombatants: [],
    failedCombatants: [],
  };
}

function emptyTurnRecord() {
  return {
    ended: false,
    endedBy: null,
    endedAt: null,
    reopenedAt: null,
    skipped: false,
    reopened: false,
    startStatus: BOUNDARY_STATUS.PENDING,
    endStatus: BOUNDARY_STATUS.PENDING,
    startReason: null,
    endReason: null,
    startClaimed: false,
    startProcessed: false,
    endClaimed: false,
    endProcessed: false,
    administrativeStatus: null,
    delayedTurn: null,
  };
}

export { emptyTurnRecord };

/**
 * Snapshot a new lifecycle instance for entering a phase.
 * @param {{ phase: string, round: number, roster: string[], phaseInstanceId?: string }} args
 */
export function createLifecycle({ phase, round, roster, phaseInstanceId = null } = {}) {
  const ids = [...new Set((roster ?? []).map(String).filter(Boolean))];
  const turns = {};
  for (const id of ids) turns[id] = emptyTurnRecord();

  const instanceId = phaseInstanceId || createPhaseInstanceId();
  return {
    phaseInstanceId: instanceId,
    round: Math.max(1, Number(round || 1) || 1),
    phase: PHASE_ORDER.includes(phase) ? phase : PHASES.VANGUARD,
    status: LIFECYCLE_STATUS.PREPARING,
    roster: ids,
    forcedAdvance: false,
    start: emptyBoundaryBlock(BOUNDARY_STATUS.PENDING),
    end: emptyBoundaryBlock(BOUNDARY_STATUS.PENDING),
    turns,
    timing: createTiming({ phaseInstanceId: instanceId }),
  };
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function sanitizeFailedList(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((entry) => {
      if (typeof entry === "string") return { id: String(entry), reason: "failed" };
      if (!isPlainObject(entry) || entry.id == null) return null;
      return {
        id: String(entry.id),
        reason: entry.reason == null ? "failed" : String(entry.reason).slice(0, 200),
      };
    })
    .filter(Boolean);
}

function sanitizeTurn(entry) {
  if (!isPlainObject(entry)) return emptyTurnRecord();
  const startStatus = Object.values(BOUNDARY_STATUS).includes(entry.startStatus)
    ? entry.startStatus
    : BOUNDARY_STATUS.PENDING;
  const endStatus = Object.values(BOUNDARY_STATUS).includes(entry.endStatus)
    ? entry.endStatus
    : BOUNDARY_STATUS.PENDING;
  const administrativeStatus = Object.values(TURN_ADMIN_STATUS).includes(entry.administrativeStatus)
    ? entry.administrativeStatus
    : null;
  const delayedTurn = sanitizeDelayedTurn(entry.delayedTurn);
  return {
    ended: Boolean(entry.ended),
    endedBy: entry.endedBy == null || entry.endedBy === "" ? null : String(entry.endedBy),
    endedAt: Number.isFinite(Number(entry.endedAt)) ? Number(entry.endedAt) : null,
    reopenedAt: Number.isFinite(Number(entry.reopenedAt)) ? Number(entry.reopenedAt) : null,
    skipped: Boolean(entry.skipped),
    reopened: Boolean(entry.reopened),
    startStatus,
    endStatus,
    startReason: entry.startReason == null ? null : String(entry.startReason).slice(0, 200),
    endReason: entry.endReason == null ? null : String(entry.endReason).slice(0, 200),
    startClaimed:
      entry.startClaimed == null
        ? startStatus !== BOUNDARY_STATUS.PENDING
        : Boolean(entry.startClaimed),
    startProcessed:
      entry.startProcessed == null
        ? startStatus === BOUNDARY_STATUS.COMPLETED
        : Boolean(entry.startProcessed),
    endClaimed:
      entry.endClaimed == null
        ? endStatus !== BOUNDARY_STATUS.PENDING
        : Boolean(entry.endClaimed),
    endProcessed:
      entry.endProcessed == null
        ? endStatus === BOUNDARY_STATUS.COMPLETED && administrativeStatus !== TURN_ADMIN_STATUS.COMPLETE
        : Boolean(entry.endProcessed),
    administrativeStatus,
    delayedTurn,
  };
}

/**
 * Normalize the durable hand-off record used while one existing lifecycle turn
 * is parked between Vanguard and Rearguard. This is a turn snapshot, not a
 * second lifecycle: Rearguard hydrates it back into its lifecycle turn record.
 */
export function sanitizeDelayedTurn(entry, { combatantId = null, round = null } = {}) {
  if (!isPlainObject(entry)) return null;
  const workflowStatus = Object.values(TURN_WORKFLOW_STATUS).includes(entry.workflowStatus)
    ? entry.workflowStatus
    : TURN_WORKFLOW_STATUS.REVIEW;
  const startStatus = Object.values(BOUNDARY_STATUS).includes(entry.startStatus)
    ? entry.startStatus
    : BOUNDARY_STATUS.PENDING;
  const endStatus = Object.values(BOUNDARY_STATUS).includes(entry.endStatus)
    ? entry.endStatus
    : BOUNDARY_STATUS.PENDING;
  return {
    combatantId: String(entry.combatantId ?? combatantId ?? ""),
    round: Math.max(1, Number(entry.round ?? round ?? 1) || 1),
    actualTurnId: String(entry.actualTurnId || `${entry.round ?? round ?? 1}:${entry.combatantId ?? combatantId ?? "unknown"}`),
    originPhase: entry.originPhase === PHASES.VANGUARD ? PHASES.VANGUARD : null,
    originPhaseInstanceId:
      entry.originPhaseInstanceId == null || entry.originPhaseInstanceId === ""
        ? null
        : String(entry.originPhaseInstanceId),
    resumePhase: entry.resumePhase === PHASES.REARGUARD ? PHASES.REARGUARD : null,
    intentional: entry.intentional === true,
    workflowStatus,
    delayedAt: Number.isFinite(Number(entry.delayedAt)) ? Number(entry.delayedAt) : null,
    delayedBy: entry.delayedBy == null || entry.delayedBy === "" ? null : String(entry.delayedBy),
    startStatus,
    startReason: entry.startReason == null ? null : String(entry.startReason).slice(0, 200),
    startClaimed: Boolean(entry.startClaimed),
    startProcessed: Boolean(entry.startProcessed),
    endStatus,
    endReason: entry.endReason == null ? null : String(entry.endReason).slice(0, 200),
    endClaimed: Boolean(entry.endClaimed),
    endProcessed: Boolean(entry.endProcessed),
  };
}

function sanitizeBoundaryBlock(block) {
  if (!isPlainObject(block)) return emptyBoundaryBlock();
  const status = Object.values(BOUNDARY_STATUS).includes(block.status)
    ? block.status
    : BOUNDARY_STATUS.PENDING;
  return {
    status,
    startedAt: Number.isFinite(Number(block.startedAt)) ? Number(block.startedAt) : null,
    completedAt: Number.isFinite(Number(block.completedAt)) ? Number(block.completedAt) : null,
    processedCombatants: Array.isArray(block.processedCombatants)
      ? block.processedCombatants.map(String).filter(Boolean)
      : [],
    failedCombatants: sanitizeFailedList(block.failedCombatants),
  };
}

/**
 * Normalize lifecycle for persistence. Drops stale turn keys not in combat.
 * Preserves completed audit for roster members that still exist.
 * Does not invent start/end results for combatants added after snapshot.
 */
export function normalizeLifecycle(lifecycle, { combatantIds = null } = {}) {
  if (lifecycle == null) return null;
  if (!isPlainObject(lifecycle)) return null;

  const idSet = combatantIds == null ? null : new Set([...combatantIds].map(String));
  const phase = PHASE_ORDER.includes(lifecycle.phase) ? lifecycle.phase : PHASES.VANGUARD;
  if (!isLifecyclePhase(phase) && lifecycle.status !== LIFECYCLE_STATUS.ENDED) {
    // Initiative and unknown phases do not keep an active lifecycle.
    if (!isLifecyclePhase(lifecycle.phase)) return null;
  }

  const status = Object.values(LIFECYCLE_STATUS).includes(lifecycle.status)
    ? lifecycle.status
    : LIFECYCLE_STATUS.OPEN;

  let roster = Array.isArray(lifecycle.roster)
    ? lifecycle.roster.map(String).filter(Boolean)
    : [];
  // De-dupe while preserving order.
  const seen = new Set();
  roster = roster.filter((id) => {
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });

  // Prune deleted combatants from unfinished roster tracking, but keep completed
  // turn audit for still-present combatants. Remove entirely-missing combatants.
  if (idSet) {
    roster = roster.filter((id) => idSet.has(id));
  }

  const turns = {};
  for (const id of roster) {
    turns[id] = sanitizeTurn(lifecycle.turns?.[id]);
  }
  // Preserve turn records for roster members only (not late joiners).
  if (isPlainObject(lifecycle.turns)) {
    for (const [id, entry] of Object.entries(lifecycle.turns)) {
      if (turns[id]) continue;
      if (idSet && !idSet.has(String(id))) continue;
      // Stale non-roster entries: only keep completed audit if still in combat.
      const cleaned = sanitizeTurn(entry);
      if (
        cleaned.startStatus === BOUNDARY_STATUS.COMPLETED ||
        cleaned.endStatus === BOUNDARY_STATUS.COMPLETED
      ) {
        // Not in current roster — drop; roster is the authoritative set.
      }
    }
  }

  const phaseInstanceId = String(lifecycle.phaseInstanceId || createPhaseInstanceId());
  const timing = normalizeTiming(lifecycle.timing ?? createTiming({ phaseInstanceId }), {
    combatantIds: idSet ?? roster,
    phaseInstanceId,
  });

  return {
    phaseInstanceId,
    round: Math.max(1, Number(lifecycle.round || 1) || 1),
    phase,
    status,
    roster,
    forcedAdvance: Boolean(lifecycle.forcedAdvance),
    start: sanitizeBoundaryBlock(lifecycle.start),
    end: sanitizeBoundaryBlock(lifecycle.end),
    turns,
    timing,
  };
}

/**
 * After reload, convert uncertain Processing entries into Interrupted for GM review.
 */
export function interruptUncertainProcessing(lifecycle) {
  if (!lifecycle) return null;
  const next = structuredClone(lifecycle);
  let interrupted = false;

  if (
    [LIFECYCLE_STATUS.STARTING, LIFECYCLE_STATUS.ENDING].includes(next.status) ||
    next.start?.status === BOUNDARY_STATUS.PROCESSING ||
    next.end?.status === BOUNDARY_STATUS.PROCESSING
  ) {
    // Leave overall status as interrupted only when mid-boundary.
    if ([LIFECYCLE_STATUS.STARTING, LIFECYCLE_STATUS.ENDING, LIFECYCLE_STATUS.PREPARING].includes(next.status)) {
      next.status = LIFECYCLE_STATUS.INTERRUPTED;
      interrupted = true;
    }
  }

  for (const id of next.roster ?? []) {
    const turn = next.turns?.[id];
    if (!turn) continue;
    if (turn.startStatus === BOUNDARY_STATUS.PROCESSING) {
      turn.startStatus = BOUNDARY_STATUS.INTERRUPTED;
      turn.startReason = turn.startReason || "interrupted-reload";
      interrupted = true;
    }
    if (turn.endStatus === BOUNDARY_STATUS.PROCESSING) {
      turn.endStatus = BOUNDARY_STATUS.INTERRUPTED;
      turn.endReason = turn.endReason || "interrupted-reload";
      interrupted = true;
    }
  }

  if (
    next.start?.status === BOUNDARY_STATUS.PROCESSING ||
    (interrupted && next.status === LIFECYCLE_STATUS.STARTING)
  ) {
    next.start.status = BOUNDARY_STATUS.FAILED;
    next.status = LIFECYCLE_STATUS.INTERRUPTED;
  }
  if (
    next.end?.status === BOUNDARY_STATUS.PROCESSING ||
    (interrupted && next.status === LIFECYCLE_STATUS.ENDING)
  ) {
    next.end.status = BOUNDARY_STATUS.FAILED;
    next.status = LIFECYCLE_STATUS.INTERRUPTED;
  }

  return next;
}

/**
 * Canonical per-combatant lifecycle status for UI, header counts, and phase advancement.
 * endStatus is authoritative for ordinary completion; legacy ended without endStatus is Review.
 */
export function getCombatantLifecycleStatus(lifecycle, combatantId) {
  const id = String(combatantId ?? "");
  const turn = lifecycle?.turns?.[id] ?? null;
  const startStatus = turn?.startStatus ?? BOUNDARY_STATUS.PENDING;
  const endStatus = turn?.endStatus ?? BOUNDARY_STATUS.PENDING;
  const startReady =
    startStatus === BOUNDARY_STATUS.COMPLETED || startStatus === BOUNDARY_STATUS.SKIPPED;
  const reopened = Boolean(turn?.reopened);
  const delayed = Boolean(
    turn?.delayedTurn?.workflowStatus === TURN_WORKFLOW_STATUS.DELAYED &&
    endStatus === BOUNDARY_STATUS.PENDING &&
    !turn?.ended &&
    !turn?.skipped,
  );
  const turnComplete = !reopened && endStatus === BOUNDARY_STATUS.COMPLETED;
  const turnSkipped = !reopened && (endStatus === BOUNDARY_STATUS.SKIPPED || Boolean(turn?.skipped));
  const needsReview =
    turn?.administrativeStatus === TURN_ADMIN_STATUS.REVIEW ||
    turn?.delayedTurn?.workflowStatus === TURN_WORKFLOW_STATUS.REVIEW ||
    startStatus === BOUNDARY_STATUS.FAILED ||
    startStatus === BOUNDARY_STATUS.INTERRUPTED ||
    endStatus === BOUNDARY_STATUS.FAILED ||
    endStatus === BOUNDARY_STATUS.INTERRUPTED ||
    // Legacy 0.3.4-style mark without native end claim.
    Boolean(turn?.ended && !turnComplete && !turnSkipped && endStatus === BOUNDARY_STATUS.PENDING);
  const resolvedForAdvancement = !needsReview && (turnComplete || turnSkipped);
  const legacyEndedPending = Boolean(
    turn?.ended && endStatus === BOUNDARY_STATUS.PENDING && !turnSkipped,
  );
  return {
    combatantId: id,
    startStatus,
    endStatus,
    startReady,
    turnComplete,
    turnSkipped,
    needsReview,
    resolvedForAdvancement,
    legacyEndedPending,
    endedFlag: Boolean(turn?.ended || turn?.skipped),
    reopened,
    startClaimed: Boolean(turn?.startClaimed),
    startProcessed: Boolean(turn?.startProcessed),
    endClaimed: Boolean(turn?.endClaimed),
    endProcessed: Boolean(turn?.endProcessed),
    administrativeStatus: turn?.administrativeStatus ?? null,
    delayed,
    workflowStatus: needsReview
      ? TURN_WORKFLOW_STATUS.REVIEW
      : turnComplete
        ? TURN_WORKFLOW_STATUS.COMPLETED
        : turnSkipped
          ? TURN_WORKFLOW_STATUS.SKIPPED
          : delayed
            ? TURN_WORKFLOW_STATUS.DELAYED
            : startReady
              ? TURN_WORKFLOW_STATUS.ACTIVE
              : TURN_WORKFLOW_STATUS.PENDING,
  };
}

/**
 * Roster progress using the same completion selector as phase advancement.
 * X = complete or skipped end boundaries; Review is counted separately and is not ordinary complete.
 */
export function lifecycleProgress(lifecycle, { combatantIds = null } = {}) {
  if (!lifecycle?.roster) {
    return {
      total: 0,
      ended: 0,
      review: 0,
      remaining: [],
      reviewIds: [],
      complete: false,
    };
  }
  const idSet = combatantIds == null ? null : new Set([...combatantIds].map(String));
  const active = lifecycle.roster.filter((id) => !idSet || idSet.has(String(id)));
  const remaining = [];
  const reviewIds = [];
  let ended = 0;
  let review = 0;
  for (const id of active) {
    const status = getCombatantLifecycleStatus(lifecycle, id);
    if (status.resolvedForAdvancement) {
      ended += 1;
      continue;
    }
    if (status.needsReview) {
      review += 1;
      reviewIds.push(id);
    }
    remaining.push(id);
  }
  return {
    total: active.length,
    ended,
    review,
    remaining,
    reviewIds,
    complete: active.length === 0 || (remaining.length === 0 && review === 0),
  };
}

/** Ordinary finished for claim/end UI: resolved end boundary, or legacy unfinished claim still blocking re-claim. */
export function isTurnFinished(lifecycle, combatantId) {
  const status = getCombatantLifecycleStatus(lifecycle, combatantId);
  return status.resolvedForAdvancement || status.legacyEndedPending || status.endedFlag;
}

/** True only when native (or tracking) end boundary completed — not skipped, not legacy-only. */
export function isTurnEndedComplete(lifecycle, combatantId) {
  return getCombatantLifecycleStatus(lifecycle, combatantId).turnComplete;
}

function startBoundaryReady(turn) {
  const status = turn?.startStatus ?? BOUNDARY_STATUS.PENDING;
  return status === BOUNDARY_STATUS.COMPLETED || status === BOUNDARY_STATUS.SKIPPED;
}

function endBoundarySettled(turn) {
  const status = turn?.endStatus ?? BOUNDARY_STATUS.PENDING;
  return status === BOUNDARY_STATUS.COMPLETED || status === BOUNDARY_STATUS.SKIPPED;
}

/**
 * End Turn is allowed only when the phase is open, start finished, and end not yet claimed.
 */
export function canEndTurn(lifecycle, combatantId) {
  if (!lifecycle || lifecycle.status !== LIFECYCLE_STATUS.OPEN) return false;
  const id = String(combatantId);
  if (!lifecycle.roster?.includes(id)) return false;
  const status = getCombatantLifecycleStatus(lifecycle, id);
  if (status.resolvedForAdvancement) return false;
  if (status.needsReview) return false;
  if (status.legacyEndedPending) return false;
  if (!status.startReady) return false;
  if (status.endStatus === BOUNDARY_STATUS.PROCESSING) return false;
  if ([BOUNDARY_STATUS.FAILED, BOUNDARY_STATUS.INTERRUPTED].includes(status.endStatus)) return false;
  if (status.endedFlag && !status.legacyEndedPending && !status.reopened) return false;
  return true;
}

/**
 * Reopen only the NelTempo turn workflow. Settled native/admin boundary claims
 * are preserved and therefore cannot be replayed by a later close.
 */
export function canReopenTurn(lifecycle, combatantId) {
  if (!lifecycle || ![LIFECYCLE_STATUS.OPEN, LIFECYCLE_STATUS.COMPLETE].includes(lifecycle.status)) return false;
  if ([LIFECYCLE_STATUS.ENDING, LIFECYCLE_STATUS.ENDED].includes(lifecycle.status)) return false;
  const id = String(combatantId);
  if (!lifecycle.roster?.includes(id)) return false;
  const status = getCombatantLifecycleStatus(lifecycle, id);
  if (status.reopened || (status.needsReview && !status.legacyEndedPending)) return false;
  const turn = lifecycle.turns?.[id];
  if (!turn?.ended && !turn?.skipped) return false;
  if ([BOUNDARY_STATUS.PROCESSING, BOUNDARY_STATUS.FAILED, BOUNDARY_STATUS.INTERRUPTED].includes(status.endStatus)) {
    return false;
  }
  // Reopen is workflow-only. Completed/skipped claims remain settled, and a
  // legacy mark-only turn keeps its Pending boundary for an explicit End Turn.
  return true;
}

/**
 * Compact UI status for portrait lifecycle pips (no internal IDs).
 * @returns {"start-pending"|"starting"|"ready"|"delayed"|"ended"|"review"|"skipped"|null}
 */
export function combatantLifecycleUiStatus(lifecycle, combatantId) {
  if (!lifecycle?.turns) return null;
  const id = String(combatantId);
  if (!lifecycle.roster?.includes(id)) return null;
  const status = getCombatantLifecycleStatus(lifecycle, id);
  if (status.needsReview) return "review";
  if (status.turnSkipped) return "skipped";
  if (status.turnComplete) return "ended";
  if (status.delayed) return "delayed";
  const turn = lifecycle.turns[id];
  if (
    turn?.startStatus === BOUNDARY_STATUS.PROCESSING ||
    turn?.endStatus === BOUNDARY_STATUS.PROCESSING
  ) {
    return "starting";
  }
  if (!status.startReady) return "start-pending";
  if (lifecycle.status === LIFECYCLE_STATUS.OPEN || lifecycle.status === LIFECYCLE_STATUS.COMPLETE) {
    return "ready";
  }
  return null;
}

/**
 * Whether the phase may advance without GM process/skip of remaining ends.
 * Uses the same selector as the header Ended X/Y count.
 */
export function phaseAdvanceReady(lifecycle, { combatantIds = null } = {}) {
  if (!lifecycle) return true;
  const progress = lifecycleProgress(lifecycle, { combatantIds });
  return progress.complete;
}

function markDelayedTransferResolved(state, id, workflowStatus) {
  const turn = state.lifecycle?.turns?.[id];
  if (turn?.delayedTurn) turn.delayedTurn.workflowStatus = workflowStatus;
  if (state.delayed?.[id]) delete state.delayed[id];
}

/**
 * Park an already-started Vanguard turn for Rearguard without claiming or
 * processing its End boundary. Removing it from the Vanguard roster makes the
 * phase guard lane-aware; the durable snapshot is hydrated in Rearguard.
 */
export function delayActiveTurnToRearguard(
  state,
  combatantId,
  {
    userId = null,
    at = Date.now(),
    expectedRound = null,
    expectedPhaseInstanceId = null,
  } = {},
) {
  const next = cloneState(state);
  const id = String(combatantId);
  const lifecycle = next.lifecycle;
  if (next.phase !== PHASES.VANGUARD || lifecycle?.phase !== PHASES.VANGUARD) {
    return { state: next, changed: false, reason: "not-vanguard" };
  }
  if (expectedRound != null && Number(expectedRound) !== Number(next.round)) {
    return { state: next, changed: false, reason: "stale-round" };
  }
  if (
    expectedPhaseInstanceId != null &&
    String(expectedPhaseInstanceId) !== String(lifecycle.phaseInstanceId)
  ) {
    return { state: next, changed: false, reason: "stale-phase" };
  }
  if (Number(lifecycle.round) !== Number(next.round)) {
    return { state: next, changed: false, reason: "stale-lifecycle" };
  }
  if (next.delayed?.[id]) return { state: next, changed: false, reason: "already-delayed" };
  if (next.activeCombatantId !== id) return { state: next, changed: false, reason: "not-active" };
  if (lifecycle.status !== LIFECYCLE_STATUS.OPEN || !lifecycle.roster?.includes(id)) {
    return { state: next, changed: false, reason: "lifecycle-not-open" };
  }
  const turn = lifecycle.turns?.[id];
  if (!turn) return { state: next, changed: false, reason: "missing-turn" };
  if (turn.ended || turn.skipped || [BOUNDARY_STATUS.COMPLETED, BOUNDARY_STATUS.SKIPPED].includes(turn.endStatus)) {
    return { state: next, changed: false, reason: "already-ended" };
  }
  if (turn.administrativeStatus === TURN_ADMIN_STATUS.REVIEW) {
    return { state: next, changed: false, reason: "review" };
  }
  if (turn.startStatus !== BOUNDARY_STATUS.COMPLETED || !turn.startClaimed || !turn.startProcessed) {
    if ([BOUNDARY_STATUS.PENDING, BOUNDARY_STATUS.SKIPPED].includes(turn.startStatus)) {
      return { state: next, changed: false, reason: "not-started" };
    }
    turn.administrativeStatus = TURN_ADMIN_STATUS.REVIEW;
    return { state: next, changed: false, reason: "ambiguous-start", review: true };
  }
  if (turn.endStatus !== BOUNDARY_STATUS.PENDING || turn.endClaimed || turn.endProcessed) {
    turn.administrativeStatus = TURN_ADMIN_STATUS.REVIEW;
    return { state: next, changed: false, reason: "ambiguous-end", review: true };
  }

  const delayedAt = Number(at) || Date.now();
  const delayedTurn = sanitizeDelayedTurn({
    combatantId: id,
    round: next.round,
    actualTurnId: `${next.round}:${lifecycle.phaseInstanceId}:${id}`,
    originPhase: PHASES.VANGUARD,
    originPhaseInstanceId: lifecycle.phaseInstanceId,
    resumePhase: PHASES.REARGUARD,
    intentional: true,
    workflowStatus: TURN_WORKFLOW_STATUS.DELAYED,
    delayedAt,
    delayedBy: userId,
    startStatus: turn.startStatus,
    startReason: turn.startReason,
    startClaimed: turn.startClaimed,
    startProcessed: turn.startProcessed,
    endStatus: BOUNDARY_STATUS.PENDING,
    endReason: null,
    endClaimed: false,
    endProcessed: false,
  });
  next.delayed ??= {};
  next.delayed[id] = delayedTurn;
  const result = next.results?.[id];
  if (result && Number(result.round ?? next.round) === Number(next.round)) {
    result.phase = PHASES.REARGUARD;
  }
  lifecycle.roster = lifecycle.roster.filter((entry) => String(entry) !== id);
  delete lifecycle.turns[id];
  lifecycle.start.processedCombatants = (lifecycle.start.processedCombatants ?? []).filter(
    (entry) => String(entry) !== id,
  );
  lifecycle.start.failedCombatants = (lifecycle.start.failedCombatants ?? []).filter(
    (entry) => String(entry.id) !== id,
  );
  lifecycle.end.processedCombatants = (lifecycle.end.processedCombatants ?? []).filter(
    (entry) => String(entry) !== id,
  );
  lifecycle.end.failedCombatants = (lifecycle.end.failedCombatants ?? []).filter(
    (entry) => String(entry.id) !== id,
  );
  if (next.acted) delete next.acted[id];
  next.activeCombatantId = null;
  const progress = lifecycleProgress(lifecycle);
  lifecycle.status = progress.complete ? LIFECYCLE_STATUS.COMPLETE : LIFECYCLE_STATUS.OPEN;
  return { state: next, changed: true, reason: null, delayedTurn };
}

/** Hydrate current-round delayed turn snapshots into a new Rearguard lifecycle. */
export function hydrateDelayedTurns(state) {
  const next = cloneState(state);
  const lifecycle = next.lifecycle;
  if (next.phase !== PHASES.REARGUARD || lifecycle?.phase !== PHASES.REARGUARD) return next;
  for (const id of lifecycle.roster ?? []) {
    const record = sanitizeDelayedTurn(next.delayed?.[id], {
      combatantId: id,
      round: next.round,
    });
    if (!record) continue;
    const turn = lifecycle.turns?.[id] ?? emptyTurnRecord();
    lifecycle.turns[id] = turn;
    const valid =
      record.intentional &&
      record.workflowStatus === TURN_WORKFLOW_STATUS.DELAYED &&
      record.originPhase === PHASES.VANGUARD &&
      record.resumePhase === PHASES.REARGUARD &&
      Number(record.round) === Number(next.round) &&
      record.startStatus === BOUNDARY_STATUS.COMPLETED &&
      record.startClaimed &&
      record.startProcessed &&
      record.endStatus === BOUNDARY_STATUS.PENDING &&
      !record.endClaimed &&
      !record.endProcessed;
    turn.delayedTurn = { ...record };
    turn.startStatus = record.startStatus;
    turn.startReason = record.startReason;
    turn.startClaimed = record.startClaimed;
    turn.startProcessed = record.startProcessed;
    turn.endStatus = record.endStatus;
    turn.endReason = record.endReason;
    turn.endClaimed = record.endClaimed;
    turn.endProcessed = record.endProcessed;
    turn.ended = false;
    turn.skipped = false;
    turn.administrativeStatus = valid ? null : TURN_ADMIN_STATUS.REVIEW;
    if (!valid) turn.delayedTurn.workflowStatus = TURN_WORKFLOW_STATUS.REVIEW;
    if (valid && !lifecycle.start.processedCombatants.includes(id)) {
      lifecycle.start.processedCombatants.push(id);
    }
    if (next.acted) delete next.acted[id];
  }
  return next;
}

export function unresolvedDelayedTurnIds(state) {
  return Object.entries(state?.delayed ?? {})
    .filter(([, entry]) => {
      const record = sanitizeDelayedTurn(entry, { round: state?.round });
      return record &&
        Number(record.round) === Number(state?.round) &&
        [TURN_WORKFLOW_STATUS.DELAYED, TURN_WORKFLOW_STATUS.REVIEW].includes(record.workflowStatus);
    })
    .map(([id]) => String(id));
}

/** Emergency Guard-Off cleanup for corrupt/missing Rearguard roster entries. */
export function skipUnresolvedDelayedTurns(state) {
  const next = cloneState(state);
  const skipped = unresolvedDelayedTurnIds(next);
  for (const id of skipped) {
    if (next.delayed?.[id]) delete next.delayed[id];
    next.acted ??= {};
    next.acted[id] = true;
    if (next.activeCombatantId === id) next.activeCombatantId = null;
  }
  return { state: next, changed: skipped.length > 0, skipped };
}

function settleAdministrativeStart(lifecycle, turn, id, reason) {
  if (![BOUNDARY_STATUS.COMPLETED, BOUNDARY_STATUS.SKIPPED].includes(turn.startStatus)) {
    turn.startStatus = BOUNDARY_STATUS.SKIPPED;
    turn.startReason = reason;
    turn.startClaimed = true;
    turn.startProcessed = false;
  }
  lifecycle.start.failedCombatants = (lifecycle.start.failedCombatants ?? []).filter((entry) => entry.id !== id);
}

/**
 * Mark one combatant skipped without native end processing (explicit GM Mark Skipped).
 */
export function markTurnSkipped(state, combatantId, { userId = null, at = Date.now(), reason = "marked-skipped" } = {}) {
  const next = cloneState(state);
  const lifecycle = next.lifecycle;
  const id = String(combatantId);
  if (!lifecycle || ![
    LIFECYCLE_STATUS.OPEN,
    LIFECYCLE_STATUS.COMPLETE,
    LIFECYCLE_STATUS.ERROR,
    LIFECYCLE_STATUS.INTERRUPTED,
  ].includes(lifecycle.status)) {
    return { state: next, changed: false, reason: "lifecycle-not-open" };
  }
  if (!lifecycle.roster?.includes(id)) {
    return { state: next, changed: false, reason: "not-in-roster" };
  }
  lifecycle.turns ??= {};
  lifecycle.turns[id] ??= emptyTurnRecord();
  const turn = lifecycle.turns[id];
  if (turn.endStatus === BOUNDARY_STATUS.COMPLETED) {
    return { state: next, changed: false, reason: "already-complete" };
  }
  if (turn.endStatus === BOUNDARY_STATUS.SKIPPED && turn.skipped) {
    return { state: next, changed: false, reason: "already-skipped" };
  }
  settleAdministrativeStart(lifecycle, turn, id, "gm-mark-skipped-start");
  turn.skipped = true;
  turn.ended = true;
  turn.endedBy = userId == null ? null : String(userId);
  turn.endedAt = Number(at) || Date.now();
  turn.reopenedAt = null;
  turn.reopened = false;
  turn.endStatus = BOUNDARY_STATUS.SKIPPED;
  turn.endReason = reason;
  turn.endClaimed = true;
  turn.endProcessed = false;
  turn.administrativeStatus = TURN_ADMIN_STATUS.SKIPPED;
  markDelayedTransferResolved(next, id, TURN_WORKFLOW_STATUS.SKIPPED);
  lifecycle.end.failedCombatants = (lifecycle.end.failedCombatants ?? []).filter((e) => e.id !== id);
  next.acted ??= {};
  next.acted[id] = true;
  if (next.activeCombatantId === id) next.activeCombatantId = null;
  const progress = lifecycleProgress(lifecycle);
  lifecycle.status = progress.complete ? LIFECYCLE_STATUS.COMPLETE : LIFECYCLE_STATUS.OPEN;
  return { state: next, changed: true, reason: null };
}

/**
 * Mark pending end boundaries skipped without native processing (Advance Without Processing).
 * Preserves COMPLETED boundaries. Converts pending/failed/interrupted (Review) to Skipped.
 */
export function skipPendingEnds(state, { reason = "advance-without-processing" } = {}) {
  const next = cloneState(state);
  const lifecycle = next.lifecycle;
  if (!lifecycle) return { state: next, changed: false, skipped: [] };
  const skipped = [];
  for (const id of endCandidates(lifecycle)) {
    const turn = lifecycle.turns?.[id] ?? emptyTurnRecord();
    lifecycle.turns[id] = turn;
    if (turn.endStatus === BOUNDARY_STATUS.COMPLETED) continue;
    turn.endStatus = BOUNDARY_STATUS.SKIPPED;
    turn.endReason = reason;
    turn.endClaimed = true;
    turn.endProcessed = false;
    turn.administrativeStatus = TURN_ADMIN_STATUS.SKIPPED;
    markDelayedTransferResolved(next, id, TURN_WORKFLOW_STATUS.SKIPPED);
    turn.skipped = true;
    turn.ended = true;
    turn.reopened = false;
    if (!turn.endedAt) turn.endedAt = Date.now();
    lifecycle.end.failedCombatants = (lifecycle.end.failedCombatants ?? []).filter((e) => e.id !== id);
    next.acted ??= {};
    next.acted[id] = true;
    skipped.push(id);
  }
  const progress = lifecycleProgress(lifecycle);
  if (progress.complete && [LIFECYCLE_STATUS.OPEN, LIFECYCLE_STATUS.COMPLETE].includes(lifecycle.status)) {
    lifecycle.status = LIFECYCLE_STATUS.COMPLETE;
  }
  return { state: next, changed: skipped.length > 0, skipped };
}

/**
 * Mark End Turn (idempotent). Returns { state, changed }.
 */
export function markTurnEnded(state, combatantId, { userId = null, at = Date.now() } = {}) {
  const next = cloneState(state);
  const lifecycle = next.lifecycle;
  const id = String(combatantId);
  if (!lifecycle || lifecycle.status !== LIFECYCLE_STATUS.OPEN) {
    return { state: next, changed: false, reason: "lifecycle-not-open" };
  }
  if (!lifecycle.roster?.includes(id)) {
    return { state: next, changed: false, reason: "not-in-roster" };
  }
  lifecycle.turns ??= {};
  lifecycle.turns[id] ??= emptyTurnRecord();
  const turn = lifecycle.turns[id];
  if (turn.ended || turn.skipped) {
    return { state: next, changed: false, reason: "already-ended" };
  }
  turn.ended = true;
  turn.endedBy = userId == null ? null : String(userId);
  turn.endedAt = Number(at) || Date.now();
  turn.reopenedAt = null;
  turn.reopened = false;
  markDelayedTransferResolved(next, id, TURN_WORKFLOW_STATUS.COMPLETED);
  next.acted ??= {};
  next.acted[id] = true;
  if (next.activeCombatantId === id) next.activeCombatantId = null;

  const progress = lifecycleProgress(lifecycle);
  if (progress.complete && lifecycle.status === LIFECYCLE_STATUS.OPEN) {
    lifecycle.status = LIFECYCLE_STATUS.COMPLETE;
  }
  return { state: next, changed: true, reason: null };
}

/**
 * Reopen a finished turn before phase end.
 */
export function reopenTurn(state, combatantId, { at = Date.now() } = {}) {
  const next = cloneState(state);
  const lifecycle = next.lifecycle;
  const id = String(combatantId);
  if (!canReopenTurn(lifecycle, id)) {
    return { state: next, changed: false, reason: "cannot-reopen" };
  }
  const turn = lifecycle.turns[id];
  turn.ended = false;
  turn.endedBy = null;
  turn.endedAt = null;
  turn.reopenedAt = Number(at) || Date.now();
  turn.reopened = true;
  turn.skipped = false;
  if (next.acted) delete next.acted[id];
  if (lifecycle.status === LIFECYCLE_STATUS.COMPLETE) {
    lifecycle.status = LIFECYCLE_STATUS.OPEN;
  }
  return { state: next, changed: true, reason: null };
}

/**
 * Administrative completion: settle the turn without invoking PF2e end-turn.
 * The claimed-but-unprocessed flags make the distinction inspectable and keep
 * subsequent End Turn/reopen operations exactly-once safe.
 */
export function markTurnCompleteAdministrative(
  state,
  combatantId,
  { userId = null, at = Date.now(), reason = "gm-mark-complete" } = {},
) {
  const next = cloneState(state);
  const lifecycle = next.lifecycle;
  const id = String(combatantId);
  if (!lifecycle || ![
    LIFECYCLE_STATUS.OPEN,
    LIFECYCLE_STATUS.COMPLETE,
    LIFECYCLE_STATUS.ERROR,
    LIFECYCLE_STATUS.INTERRUPTED,
  ].includes(lifecycle.status)) {
    return { state: next, changed: false, reason: "lifecycle-not-open" };
  }
  if (!lifecycle.roster?.includes(id)) {
    return { state: next, changed: false, reason: "not-in-roster" };
  }
  lifecycle.turns ??= {};
  lifecycle.turns[id] ??= emptyTurnRecord();
  const turn = lifecycle.turns[id];
  if (turn.endStatus === BOUNDARY_STATUS.PROCESSING) {
    return { state: next, changed: false, reason: "boundary-processing" };
  }
  settleAdministrativeStart(lifecycle, turn, id, "gm-mark-complete-start");
  if (turn.endStatus === BOUNDARY_STATUS.COMPLETED && turn.endProcessed) {
    if (turn.administrativeStatus !== TURN_ADMIN_STATUS.REVIEW) {
      return { state: next, changed: false, reason: "already-processed" };
    }
    turn.administrativeStatus = null;
    turn.ended = true;
    turn.endedBy = userId == null ? turn.endedBy : String(userId);
    turn.endedAt ??= Number(at) || Date.now();
    turn.reopened = false;
    markDelayedTransferResolved(next, id, TURN_WORKFLOW_STATUS.COMPLETED);
    next.acted ??= {};
    next.acted[id] = true;
    const restoredProgress = lifecycleProgress(lifecycle);
    lifecycle.status = restoredProgress.complete ? LIFECYCLE_STATUS.COMPLETE : LIFECYCLE_STATUS.OPEN;
    return { state: next, changed: true, reason: null };
  }
  turn.ended = true;
  turn.endedBy = userId == null ? null : String(userId);
  turn.endedAt = Number(at) || Date.now();
  turn.reopenedAt = null;
  turn.reopened = false;
  turn.skipped = false;
  turn.endStatus = BOUNDARY_STATUS.COMPLETED;
  turn.endReason = reason;
  turn.endClaimed = true;
  turn.endProcessed = false;
  turn.administrativeStatus = TURN_ADMIN_STATUS.COMPLETE;
  markDelayedTransferResolved(next, id, TURN_WORKFLOW_STATUS.COMPLETED);
  lifecycle.end.failedCombatants = (lifecycle.end.failedCombatants ?? []).filter((entry) => entry.id !== id);
  next.acted ??= {};
  next.acted[id] = true;
  if (next.activeCombatantId === id) next.activeCombatantId = null;
  const progress = lifecycleProgress(lifecycle);
  lifecycle.status = progress.complete ? LIFECYCLE_STATUS.COMPLETE : LIFECYCLE_STATUS.OPEN;
  return { state: next, changed: true, reason: null };
}

/** Administrative review marker. Does not invoke or settle either boundary. */
export function markTurnReview(state, combatantId, { reason = "gm-mark-review" } = {}) {
  const next = cloneState(state);
  const lifecycle = next.lifecycle;
  const id = String(combatantId);
  if (!lifecycle || !lifecycle.roster?.includes(id)) {
    return { state: next, changed: false, reason: "not-in-roster" };
  }
  if ([LIFECYCLE_STATUS.PREPARING, LIFECYCLE_STATUS.STARTING, LIFECYCLE_STATUS.ENDING].includes(lifecycle.status)) {
    return { state: next, changed: false, reason: "lifecycle-busy" };
  }
  lifecycle.turns ??= {};
  lifecycle.turns[id] ??= emptyTurnRecord();
  const turn = lifecycle.turns[id];
  if (turn.startStatus === BOUNDARY_STATUS.PROCESSING || turn.endStatus === BOUNDARY_STATUS.PROCESSING) {
    return { state: next, changed: false, reason: "boundary-processing" };
  }
  turn.administrativeStatus = TURN_ADMIN_STATUS.REVIEW;
  if (turn.delayedTurn) turn.delayedTurn.workflowStatus = TURN_WORKFLOW_STATUS.REVIEW;
  if (next.delayed?.[id]) next.delayed[id].workflowStatus = TURN_WORKFLOW_STATUS.REVIEW;
  if (turn.endStatus === BOUNDARY_STATUS.PENDING) turn.endReason = reason;
  if (lifecycle.status === LIFECYCLE_STATUS.COMPLETE) lifecycle.status = LIFECYCLE_STATUS.OPEN;
  return { state: next, changed: true, reason: null };
}

/**
 * Mark remaining unfinished roster combatants as skipped (Advance Without Processing).
 * Also marks their end boundary skipped so native end is not claimed later.
 */
export function skipRemainingTurns(state, { userId = null, at = Date.now(), reason = "advance-without-processing" } = {}) {
  const next = cloneState(state);
  const lifecycle = next.lifecycle;
  if (!lifecycle || ![LIFECYCLE_STATUS.OPEN, LIFECYCLE_STATUS.COMPLETE].includes(lifecycle.status)) {
    return { state: next, changed: false, skipped: [] };
  }
  const skipped = [];
  for (const id of lifecycle.roster ?? []) {
    const turn = lifecycle.turns?.[id] ?? emptyTurnRecord();
    lifecycle.turns[id] = turn;
    if (turn.endStatus === BOUNDARY_STATUS.COMPLETED) continue;
    if (turn.endStatus === BOUNDARY_STATUS.SKIPPED && (turn.ended || turn.skipped)) continue;

    // Unfinished turns and legacy ended-without-endStatus both become Skipped.
    turn.skipped = true;
    turn.ended = true;
    turn.endedBy = userId == null ? null : String(userId);
    turn.endedAt = Number(at) || Date.now();
    turn.endStatus = BOUNDARY_STATUS.SKIPPED;
    turn.endReason = reason;
    turn.endClaimed = true;
    turn.endProcessed = false;
    turn.administrativeStatus = TURN_ADMIN_STATUS.SKIPPED;
    markDelayedTransferResolved(next, id, TURN_WORKFLOW_STATUS.SKIPPED);
    turn.reopened = false;
    lifecycle.end.failedCombatants = (lifecycle.end.failedCombatants ?? []).filter((e) => e.id !== id);
    next.acted ??= {};
    next.acted[id] = true;
    skipped.push(id);
  }
  if (next.activeCombatantId && skipped.includes(next.activeCombatantId)) {
    next.activeCombatantId = null;
  }
  const progress = lifecycleProgress(lifecycle);
  if (progress.complete) lifecycle.status = LIFECYCLE_STATUS.COMPLETE;
  return { state: next, changed: skipped.length > 0, skipped };
}

export function setLifecycleStatus(state, status) {
  const next = cloneState(state);
  if (!next.lifecycle) return next;
  next.lifecycle.status = status;
  return next;
}

export function beginStartBoundary(state) {
  const next = cloneState(state);
  if (!next.lifecycle) return next;
  next.lifecycle.status = LIFECYCLE_STATUS.STARTING;
  next.lifecycle.start = {
    ...emptyBoundaryBlock(BOUNDARY_STATUS.PROCESSING),
    startedAt: Date.now(),
    processedCombatants: [...(next.lifecycle.start?.processedCombatants ?? [])],
    failedCombatants: [...(next.lifecycle.start?.failedCombatants ?? [])],
  };
  return next;
}

export function markCombatantStartProcessing(state, combatantId) {
  const next = cloneState(state);
  const id = String(combatantId);
  if (!next.lifecycle?.turns?.[id]) return next;
  if (next.lifecycle.turns[id].startStatus === BOUNDARY_STATUS.COMPLETED) return next;
  next.lifecycle.turns[id].startStatus = BOUNDARY_STATUS.PROCESSING;
  next.lifecycle.turns[id].startReason = null;
  next.lifecycle.turns[id].startClaimed = true;
  next.lifecycle.turns[id].startProcessed = false;
  return next;
}

export function markCombatantStartResult(state, combatantId, { ok, reason = null, skipped = false } = {}) {
  const next = cloneState(state);
  const id = String(combatantId);
  const lifecycle = next.lifecycle;
  if (!lifecycle?.turns?.[id]) return next;
  const turn = lifecycle.turns[id];
  if (turn.startStatus === BOUNDARY_STATUS.COMPLETED) return next;

  if (skipped) {
    turn.startStatus = BOUNDARY_STATUS.SKIPPED;
    turn.startReason = reason;
    turn.startClaimed = true;
    turn.startProcessed = false;
  } else if (ok) {
    turn.startStatus = BOUNDARY_STATUS.COMPLETED;
    turn.startReason = null;
    turn.startClaimed = true;
    turn.startProcessed = true;
    if (turn.administrativeStatus === TURN_ADMIN_STATUS.REVIEW) turn.administrativeStatus = null;
    lifecycle.start.processedCombatants = uniquePush(lifecycle.start.processedCombatants, id);
    lifecycle.start.failedCombatants = (lifecycle.start.failedCombatants ?? []).filter((e) => e.id !== id);
  } else {
    turn.startStatus = BOUNDARY_STATUS.FAILED;
    turn.startReason = reason || "start-failed";
    turn.startClaimed = true;
    turn.startProcessed = false;
    lifecycle.start.failedCombatants = [
      ...(lifecycle.start.failedCombatants ?? []).filter((e) => e.id !== id),
      { id, reason: turn.startReason },
    ];
  }
  return next;
}

export function completeStartBoundary(state, { error = false } = {}) {
  const next = cloneState(state);
  if (!next.lifecycle) return next;
  const lifecycle = next.lifecycle;
  if (error) {
    lifecycle.status = LIFECYCLE_STATUS.ERROR;
    lifecycle.start.status = BOUNDARY_STATUS.FAILED;
    lifecycle.start.completedAt = Date.now();
    return next;
  }
  lifecycle.start.status = BOUNDARY_STATUS.COMPLETED;
  lifecycle.start.completedAt = Date.now();
  lifecycle.status = LIFECYCLE_STATUS.OPEN;
  return next;
}

export function beginEndBoundary(state, { forced = false } = {}) {
  const next = cloneState(state);
  if (!next.lifecycle) return next;
  next.lifecycle.status = LIFECYCLE_STATUS.ENDING;
  if (forced) next.lifecycle.forcedAdvance = true;
  next.lifecycle.end = {
    ...emptyBoundaryBlock(BOUNDARY_STATUS.PROCESSING),
    startedAt: Date.now(),
    processedCombatants: [...(next.lifecycle.end?.processedCombatants ?? [])],
    failedCombatants: [...(next.lifecycle.end?.failedCombatants ?? [])],
  };
  return next;
}

export function markCombatantEndProcessing(state, combatantId) {
  const next = cloneState(state);
  const id = String(combatantId);
  if (!next.lifecycle?.turns?.[id]) return next;
  if (next.lifecycle.turns[id].endStatus === BOUNDARY_STATUS.COMPLETED) return next;
  next.lifecycle.turns[id].endStatus = BOUNDARY_STATUS.PROCESSING;
  next.lifecycle.turns[id].endReason = null;
  next.lifecycle.turns[id].endClaimed = true;
  next.lifecycle.turns[id].endProcessed = false;
  if (next.delayed?.[id]) {
    next.delayed[id].workflowStatus = TURN_WORKFLOW_STATUS.REVIEW;
    next.delayed[id].endStatus = BOUNDARY_STATUS.PROCESSING;
    next.delayed[id].endReason = null;
    next.delayed[id].endClaimed = true;
    next.delayed[id].endProcessed = false;
  }
  return next;
}

export function markCombatantEndResult(state, combatantId, { ok, reason = null, skipped = false } = {}) {
  const next = cloneState(state);
  const id = String(combatantId);
  const lifecycle = next.lifecycle;
  if (!lifecycle?.turns?.[id]) return next;
  const turn = lifecycle.turns[id];
  if (turn.endStatus === BOUNDARY_STATUS.COMPLETED) return next;

  if (skipped) {
    turn.endStatus = BOUNDARY_STATUS.SKIPPED;
    turn.endReason = reason;
    turn.endClaimed = true;
    turn.endProcessed = false;
    turn.administrativeStatus = TURN_ADMIN_STATUS.SKIPPED;
    markDelayedTransferResolved(next, id, TURN_WORKFLOW_STATUS.SKIPPED);
  } else if (ok) {
    turn.endStatus = BOUNDARY_STATUS.COMPLETED;
    turn.endReason = null;
    turn.endClaimed = true;
    turn.endProcessed = true;
    turn.administrativeStatus = null;
    markDelayedTransferResolved(next, id, TURN_WORKFLOW_STATUS.COMPLETED);
    lifecycle.end.processedCombatants = uniquePush(lifecycle.end.processedCombatants, id);
    lifecycle.end.failedCombatants = (lifecycle.end.failedCombatants ?? []).filter((e) => e.id !== id);
  } else {
    turn.endStatus = BOUNDARY_STATUS.FAILED;
    turn.endReason = reason || "end-failed";
    turn.endClaimed = true;
    turn.endProcessed = false;
    lifecycle.end.failedCombatants = [
      ...(lifecycle.end.failedCombatants ?? []).filter((e) => e.id !== id),
      { id, reason: turn.endReason },
    ];
    if (next.delayed?.[id]) {
      next.delayed[id].workflowStatus = TURN_WORKFLOW_STATUS.REVIEW;
      next.delayed[id].endStatus = BOUNDARY_STATUS.FAILED;
      next.delayed[id].endReason = turn.endReason;
      next.delayed[id].endClaimed = true;
      next.delayed[id].endProcessed = false;
    }
  }
  return next;
}

export function completeEndBoundary(state, { error = false } = {}) {
  const next = cloneState(state);
  if (!next.lifecycle) return next;
  const lifecycle = next.lifecycle;
  if (error) {
    lifecycle.status = LIFECYCLE_STATUS.ERROR;
    lifecycle.end.status = BOUNDARY_STATUS.FAILED;
    lifecycle.end.completedAt = Date.now();
    return next;
  }
  lifecycle.end.status = BOUNDARY_STATUS.COMPLETED;
  lifecycle.end.completedAt = Date.now();
  lifecycle.status = LIFECYCLE_STATUS.ENDED;
  return next;
}

/**
 * Combatants still needing start processing (pending/failed/interrupted, not completed/skipped).
 */
export function startCandidates(lifecycle, { onlyFailedOrInterrupted = false } = {}) {
  if (!lifecycle?.roster) return [];
  return lifecycle.roster.filter((id) => {
    const status = lifecycle.turns?.[id]?.startStatus ?? BOUNDARY_STATUS.PENDING;
    if (status === BOUNDARY_STATUS.COMPLETED || status === BOUNDARY_STATUS.SKIPPED) return false;
    if (onlyFailedOrInterrupted) {
      return [BOUNDARY_STATUS.FAILED, BOUNDARY_STATUS.INTERRUPTED, BOUNDARY_STATUS.PENDING].includes(status);
    }
    return true;
  });
}

export function endCandidates(lifecycle, { onlyFailedOrInterrupted = false } = {}) {
  if (!lifecycle?.roster) return [];
  return lifecycle.roster.filter((id) => {
    const status = lifecycle.turns?.[id]?.endStatus ?? BOUNDARY_STATUS.PENDING;
    if (status === BOUNDARY_STATUS.COMPLETED || status === BOUNDARY_STATUS.SKIPPED) return false;
    if (onlyFailedOrInterrupted) {
      return [BOUNDARY_STATUS.FAILED, BOUNDARY_STATUS.INTERRUPTED, BOUNDARY_STATUS.PENDING].includes(status);
    }
    return true;
  });
}

const SAFE_START_RETRY_REASONS = new Set([
  "missing-combatant",
  "missing-actor",
  "unsupported-system",
  "no-native-start-method",
]);
const SAFE_END_RETRY_REASONS = new Set([
  "missing-combatant",
  "missing-actor",
  "unsupported-system",
  "no-native-end-method",
]);

/** Retry is only safe when the adapter failed before invoking a native method. */
export function canRetryStartBoundary(lifecycle, combatantId) {
  const turn = lifecycle?.turns?.[String(combatantId)];
  return Boolean(
    turn &&
    turn.startStatus === BOUNDARY_STATUS.FAILED &&
    !turn.startProcessed &&
    SAFE_START_RETRY_REASONS.has(String(turn.startReason ?? "")),
  );
}

/** Retry is only safe when the adapter failed before invoking a native method. */
export function canRetryEndBoundary(lifecycle, combatantId) {
  const turn = lifecycle?.turns?.[String(combatantId)];
  return Boolean(
    turn &&
    turn.endStatus === BOUNDARY_STATUS.FAILED &&
    !turn.endProcessed &&
    SAFE_END_RETRY_REASONS.has(String(turn.endReason ?? "")),
  );
}

export function retryableStartCandidates(lifecycle) {
  return (lifecycle?.roster ?? []).filter((id) => canRetryStartBoundary(lifecycle, id));
}

export function retryableEndCandidates(lifecycle) {
  return (lifecycle?.roster ?? []).filter((id) => canRetryEndBoundary(lifecycle, id));
}

/** Lightweight, serializable lifecycle inspector model for one combatant. */
export function buildLifecycleInspection(lifecycle, combatantId) {
  const id = String(combatantId);
  const turn = lifecycle?.turns?.[id] ?? null;
  const status = getCombatantLifecycleStatus(lifecycle, id);
  const boundary = (kind) => {
    const value = turn?.[`${kind}Status`] ?? BOUNDARY_STATUS.PENDING;
    return {
      status: value,
      claimed: Boolean(turn?.[`${kind}Claimed`]),
      processed: Boolean(turn?.[`${kind}Processed`]),
      completed: value === BOUNDARY_STATUS.COMPLETED,
      reason: turn?.[`${kind}Reason`] ?? null,
    };
  };
  return {
    combatantId: id,
    phase: lifecycle?.phase ?? null,
    round: Number(lifecycle?.round ?? 0) || 0,
    phaseInstanceId: lifecycle?.phaseInstanceId ?? null,
    lifecycleStatus: lifecycle?.status ?? null,
    turnStatus: combatantLifecycleUiStatus(lifecycle, id),
    workflowStatus: status.workflowStatus,
    delayed: status.delayed,
    actualTurnId: turn?.delayedTurn?.actualTurnId ?? null,
    originalPhase: turn?.delayedTurn?.originPhase ?? null,
    originalPhaseInstanceId: turn?.delayedTurn?.originPhaseInstanceId ?? null,
    resumePhase: turn?.delayedTurn?.resumePhase ?? null,
    intentionalDelay: Boolean(turn?.delayedTurn?.intentional),
    reopened: status.reopened,
    administrativeStatus: status.administrativeStatus,
    start: boundary("start"),
    end: boundary("end"),
  };
}

export function skipFailedStarts(state, combatantIds = null) {
  const next = cloneState(state);
  const lifecycle = next.lifecycle;
  if (!lifecycle) return next;
  const targets = combatantIds ?? startCandidates(lifecycle, { onlyFailedOrInterrupted: true });
  for (const id of targets) {
    const turn = lifecycle.turns?.[id];
    if (!turn) continue;
    if (turn.startStatus === BOUNDARY_STATUS.COMPLETED) continue;
    turn.startStatus = BOUNDARY_STATUS.SKIPPED;
    turn.startReason = turn.startReason || "skipped-by-gm";
    turn.startClaimed = true;
    turn.startProcessed = false;
    lifecycle.start.failedCombatants = (lifecycle.start.failedCombatants ?? []).filter((e) => e.id !== id);
  }
  return next;
}

export function skipFailedEnds(state, combatantIds = null) {
  const next = cloneState(state);
  const lifecycle = next.lifecycle;
  if (!lifecycle) return next;
  const targets = combatantIds ?? endCandidates(lifecycle, { onlyFailedOrInterrupted: true });
  for (const id of targets) {
    const turn = lifecycle.turns?.[id];
    if (!turn) continue;
    if (turn.endStatus === BOUNDARY_STATUS.COMPLETED) continue;
    turn.endStatus = BOUNDARY_STATUS.SKIPPED;
    turn.endReason = turn.endReason || "skipped-by-gm";
    turn.endClaimed = true;
    turn.endProcessed = false;
    turn.administrativeStatus = TURN_ADMIN_STATUS.SKIPPED;
    markDelayedTransferResolved(next, String(id), TURN_WORKFLOW_STATUS.SKIPPED);
    lifecycle.end.failedCombatants = (lifecycle.end.failedCombatants ?? []).filter((e) => e.id !== id);
  }
  return next;
}

/**
 * Whether Undo would restore across a completed phase-end boundary.
 * Uses history snapshot comparison when available.
 */
export function undoCrossesPhaseEnd(state) {
  const history = Array.isArray(state?.history) ? state.history : [];
  const entry = history[history.length - 1];
  if (!entry?.state) return false;
  const currentEnded =
    state?.lifecycle?.status === LIFECYCLE_STATUS.ENDED ||
    state?.lifecycle?.end?.status === BOUNDARY_STATUS.COMPLETED;
  const prior = entry.state;
  // Undoing from a later phase/round after end completed, or undoing while end completed.
  if (currentEnded) return true;
  if (
    prior.lifecycle?.end?.status === BOUNDARY_STATUS.COMPLETED &&
    (prior.phase !== state.phase || prior.round !== state.round)
  ) {
    return true;
  }
  // If current phase has no end completed but history label indicates phase change after end.
  if (
    prior.lifecycle?.status === LIFECYCLE_STATUS.ENDED &&
    (Number(prior.round) !== Number(state.round) || prior.phase !== state.phase)
  ) {
    return true;
  }
  return false;
}

export function attachLifecycle(state, lifecycle) {
  const next = cloneState(state);
  next.lifecycle = lifecycle;
  return next;
}

export function clearLifecycle(state) {
  const next = cloneState(state);
  next.lifecycle = null;
  return next;
}

function uniquePush(list, id) {
  const next = Array.isArray(list) ? [...list] : [];
  if (!next.includes(id)) next.push(id);
  return next;
}

/**
 * Build deterministic roster ids for a phase from combatant descriptors.
 * @param {Array<{id: string, side: string, phase?: string, initiativeTotal?: number|null, delayed?: boolean}>} combatants
 * @param {string} phase
 */
export function buildRosterIds(combatants, phase) {
  const list = (combatants ?? []).filter((c) => c?.id);
  // Placement-phase driven (supports GM Enemy/Vanguard overrides regardless of side).
  let filtered;
  if (phase === PHASES.VANGUARD) {
    filtered = list.filter((c) => c.phase === PHASES.VANGUARD);
  } else if (phase === PHASES.REARGUARD) {
    filtered = list.filter((c) => c.phase === PHASES.REARGUARD);
  } else if (phase === PHASES.ENEMY) {
    filtered = list.filter((c) => c.phase === PHASES.ENEMY);
  } else if (phase === PHASES.HAZARD) {
    filtered = list.filter((c) => c.phase === PHASES.HAZARD);
  } else {
    filtered = [];
  }

  // Deterministic: higher initiative total first, then combatant id.
  filtered.sort((a, b) => {
    const ta = Number.isFinite(Number(a.initiativeTotal)) ? Number(a.initiativeTotal) : -Infinity;
    const tb = Number.isFinite(Number(b.initiativeTotal)) ? Number(b.initiativeTotal) : -Infinity;
    if (tb !== ta) return tb - ta;
    return String(a.id).localeCompare(String(b.id));
  });
  return filtered.map((c) => String(c.id));
}
