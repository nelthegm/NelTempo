import { AUTO_ADVANCE, MODULE_ID, TIMING_MODES, MODULE_TITLE, REQUESTS, SETTINGS, SOCKET_NAME, TURN_LIFECYCLE_AUTOMATION, PHASE_LIFECYCLE_SUMMARY } from "./constants.js";
import {
  buildCountdownFromPrompt,
  rebuildCountdown,
} from "./countdown.js";
import { createGmOnlyChat } from "./gm-chat.js";
import {
  LINK_KINDS,
  followersOf,
  isFollower,
  leaderOf,
  linkFor,
  orderFollowersAfterLeaders,
  withCompanionLink,
  withSquad,
  withoutLink,
  withoutSquad,
} from "./groups.js";
import { identicalEnemyGroups, withAutoCompanionLinks } from "./groups-combat.js";
import {
  PHASES,
  beginRoundTransition,
  createState,
  markActed,
  normalizeUndoRestore,
  reclassifyResults,
  resultForCurrentRound,
  submitResult,
  undoState,
  withHistory,
  combatantPhase,
} from "./state.js";
import {
  BOUNDARY_STATUS,
  LIFECYCLE_STATUS,
  beginEndBoundary,
  beginStartBoundary,
  buildRosterIds,
  buildLifecycleInspection,
  canEndTurn,
  canReopenTurn,
  canRetryEndBoundary,
  canRetryStartBoundary,
  completeEndBoundary,
  completeStartBoundary,
  createLifecycle,
  delayActiveTurnToRearguard,
  endCandidates,
  isLifecyclePhase,
  lifecycleProgress,
  markCombatantEndProcessing,
  markCombatantEndResult,
  markCombatantStartProcessing,
  markCombatantStartResult,
  markTurnCompleteAdministrative,
  markTurnEnded,
  markTurnReview,
  markTurnSkipped,
  phaseAdvanceReady,
  reopenTurn,
  retryableEndCandidates,
  retryableStartCandidates,
  skipFailedEnds,
  skipFailedStarts,
  skipPendingEnds,
  skipRemainingTurns,
  startCandidates,
  undoCrossesPhaseEnd,
  getCombatantLifecycleStatus,
  hydrateDelayedTurns,
  skipUnresolvedDelayedTurns,
  unresolvedDelayedTurnIds,
} from "./lifecycle.js";
import {
  emitCombatantTurnEnded,
  emitCombatantTurnEnding,
  emitCombatantTurnReady,
  emitCombatantTurnStarted,
  emitLifecycleReview,
  emitPhaseLifecycleStarted,
} from "./lifecycle-hooks.js";
import { adapterReasonMessage, processEndTurn, processStartTurn } from "./pf2e-lifecycle-adapter.js";
import { clearManagedRaisedShields, expireDefensesForCombatant, expireDueRaisedShields } from "./shields.js";
import {
  processSourceLinkedBoundary,
  reconcileSourceLinkedCombat,
  releaseSourceLinkedEffects,
} from "./source-linked-timing-service.js";
import {
  SOURCE_LINK_BOUNDARY,
  reviewSourceLinkedAdministrativeBoundary,
} from "./source-linked-timing.js";
import {
  applyEndTurnTiming,
  applyReopenTiming,
  isTimingEnforced,
  reconcileTimingState,
  refreshCombatantTiming,
} from "./timing-service.js";
import {
  PLACEMENTS,
  PLACEMENT_METHODS,
  PLACEMENT_MODES,
  appendToOpenRoster,
  applyCurrentRoundPlacement,
  placeLateArrivals,
  buildEditorProjection,
  cancelQueuedCorrection,
  destinationIsCurrent,
  evaluatePlacementOptions,
  hasStartBoundaryThisRound,
  leaveOpenRoster,
  pushPlacementAudit,
  queueNextRoundCorrection,
  undoCrossesPlacementStart,
} from "./placement-editor.js";
import {
  TIMING_OVERRIDE,
  consumeTimingOverride,
  clearTimingOverride,
  evaluateDelayEligibility,
  evaluateEndTurnEligibility,
  evaluateReopenEligibility,
  grantTimingOverride,
  markPriorityResolved,
  pushTimingAudit,
  recomputePriorityGate,
  ensureTiming,
} from "./timing.js";
import {
  activationTimingSummaryHTML,
  markActivationSummaryPosted,
  reconcileActivationTiming,
  startActivationTiming,
  stopActivationTiming,
  stopAllActivationTiming,
} from "./activation-timing.js";
import { phaseTimingSummaryHTML, reconcilePhaseTiming, stopAllPhaseTiming } from "./phase-timing.js";
import {
  activePlayerOwners,
  clearNativeTurn,
  combatantIdList,
  combatantName,
  combatantSide,
  debug,
  escapeHTML,
  publicCombatantName,
  diag,
  getCombat,
  getCombatant,
  getState,
  isPrimaryGM,
  isUnavailable,
  isUnconscious,
  notify,
  runCombatMutation,
  saveState,
  safeCombatUpdate,
  resetPartyNativeInitiative,
  setNativeTurn,
  shortId,
  socketPayload,
  userCanOwnCombatant,
} from "./utils.js";

/** In-flight phase transition promises keyed by combat id (join, do not double-run). */
const phaseTransitionLocks = new Map();
/** Guard automatic-advance prompts so multi-GM does not spam. */
const autoAdvancePrompted = new Set();

function publicChat(content) {
  return ChatMessage.create({ content, speaker: { alias: MODULE_TITLE } });
}

function gmOnlyChat(content) {
  return createGmOnlyChat(content);
}

function delayBlockMessage(blockReason) {
  if (blockReason === "confused") return localize("NDI.Timing.CannotDelayConfused");
  if (blockReason === "restrained") return localize("NDI.Timing.CannotDelayRestrained");
  if (blockReason === "grabbed") return localize("NDI.Timing.CannotDelayGrabbed");
  return localize("NDI.Timing.DelayBlocked");
}

function endTurnRejectMessage(reason) {
  if (reason === "waiting-for-confused") return localize("NDI.Timing.ResolveConfusedFirst");
  if (reason === "waiting-for-priority-combatant") return localize("NDI.Timing.WaitingForPriority");
  if (reason === "priority-order-changed") return localize("NDI.Timing.PriorityOrderChanged");
  if (reason === "combatant-not-current-priority") return localize("NDI.Timing.WaitingForPriority");
  return localize("NDI.Lifecycle.CannotEndTurn");
}

function defaultEnemyDC(combat) {
  const modifiers = combat.combatants
    .filter((combatant) => combatantSide(combatant) === "enemy")
    .map((combatant) => Number(combatant.actor?.initiative?.mod ?? combatant.actor?.system?.initiative?.totalModifier ?? NaN))
    .filter(Number.isFinite);
  return modifiers.length ? 10 + Math.max(...modifiers) : 10;
}

/**
 * Phase timing mode: keep `activationTiming.phases` in step with the lifecycle.
 * The persisted phase records are the base (callers may hold a stale copy), so
 * this hook is the single owner of that array on every write.
 */
function applyPhaseTiming(combat, state, now = Date.now()) {
  if (!state || typeof state !== "object") return state;
  const enabled = isActivationTrackingEnabled() && activationTimingMode() === TIMING_MODES.PHASE;
  const base = getState(combat)?.activationTiming?.phases ?? state.activationTiming?.phases ?? [];
  // Nothing recorded and not timing phases: leave the write untouched.
  if (!enabled && base.length === 0) return state;
  const lifecycle = state.lifecycle;
  let current = null;
  if (state.enabled !== false && isLifecyclePhase(state.phase) && lifecycle?.phaseInstanceId) {
    const ids = combatantIdList(combat);
    const open = lifecycle.status === LIFECYCLE_STATUS.OPEN || lifecycle.status === LIFECYCLE_STATUS.COMPLETE;
    const actionable = lifecycle.status === LIFECYCLE_STATUS.OPEN && !phaseAdvanceReady(lifecycle, { combatantIds: ids });
    const participants = (lifecycle.roster ?? [])
      .map((id) => getCombatant(combat, id))
      .filter(Boolean)
      .map((combatant) => ({ id: combatant.id, label: safeActivationLabel(combatant), side: combatantSide(combatant) }));
    current = { id: lifecycle.phaseInstanceId, phase: state.phase, round: state.round, open, actionable, participants };
  }
  const result = reconcilePhaseTiming(base, { current, enabled, now });
  const next = structuredClone(state);
  next.activationTiming = { ...(next.activationTiming ?? {}), phases: result.records };
  return next;
}

async function persistState(combat, state, reason, { phaseTiming = true } = {}) {
  const toSave = phaseTiming ? applyPhaseTiming(combat, state) : state;
  const result = await saveState(combat, toSave, { reason });
  if (!result.ok) {
    throw result.error ?? new Error(result.reason ?? "Failed to save Dynamic Initiative state.");
  }
  return result;
}

async function mustUpdateCombat(combat, changes) {
  const result = await safeCombatUpdate(combat, changes);
  if (!result.ok) {
    throw result.error ?? new Error(result.reason ?? "Combat update failed.");
  }
  return result;
}

async function ensureCombat() {
  let combat = getCombat();
  if (!combat) {
    const controlled = canvas?.tokens?.controlled ?? [];
    if (!controlled.length) {
      notify("warn", game.i18n.localize("NDI.Notify.SelectTokens"));
      return null;
    }
    const CombatClass = CONFIG.Combat.documentClass;
    combat = await CombatClass.create({ scene: canvas.scene.id, active: true });
    await combat.createEmbeddedDocuments(
      "Combatant",
      controlled.map((token) => ({
        tokenId: token.id,
        sceneId: canvas.scene.id,
        actorId: token.actor?.id,
        hidden: token.document.hidden,
      })),
    );
  }

  // Dynamic Initiative owns the active-turn flow.  Starting Foundry's normal
  // tracker would immediately activate its first sorted combatant and fire a
  // native turn boundary before the Initiative phase has finished.  Set the
  // encounter to round 1 with no active native turn instead.
  if (!combat.started || Number(combat.round || 0) < 1) {
    await mustUpdateCombat(combat, { round: 1, turn: null });
  } else if (combat.turn != null) {
    await mustUpdateCombat(combat, { turn: null });
  }
  return combat;
}

function validateRequestUser(payload) {
  const user = game.users.get(payload.userId);
  if (!user) throw new Error(game.i18n.localize("NDI.Error.UserInactive"));
  if (!user.active) throw new Error(game.i18n.localize("NDI.Error.UserInactive"));
  return user;
}

/** START / PROMPT must be GM-authorized at every entry point (UI, API, socket). */
export function isGmEntryRequest(type) {
  return type === REQUESTS.START || type === REQUESTS.PROMPT;
}

function requireRequestUserIsGm(requestUser) {
  if (!requestUser?.isGM) throw new Error(localize("NDI.Error.GmOnly"));
  return requestUser;
}

function localize(key, data) {
  try {
    return data ? game.i18n.format(key, data) : game.i18n.localize(key);
  } catch (_error) {
    return key;
  }
}

/**
 * Build deterministic roster descriptors from the live encounter.
 * Ordering: higher initiative total first, then combatant id.
 */
function rosterDescriptors(combat, state) {
  return [...combat.combatants]
    .filter((combatant) => combatant?.id && !isUnavailable(combatant))
    .map((combatant) => {
      const side = combatantSide(combatant);
      // Followers rank with their leader so a group acts together.
      const result = resultForCurrentRound(state, leaderOf(state, combatant.id));
      return {
        id: combatant.id,
        side,
        phase: combatantPhase(state, combatant.id, side),
        initiativeTotal: result?.total ?? null,
        delayed: Boolean(state.delayed?.[combatant.id]),
      };
    });
}

function snapshotRoster(combat, state, phase) {
  return orderFollowersAfterLeaders(buildRosterIds(rosterDescriptors(combat, state), phase), state);
}

/**
 * Automatic grouping on the GM: familiars join their master, and (with Auto
 * Squads on) identical enemies stack into squads.
 */
function withAutomaticGroups(combat, state) {
  let next = withAutoCompanionLinks(combat, state).state;
  if (readSetting(SETTINGS.AUTO_SQUADS, false)) {
    for (const members of identicalEnemyGroups(combat, next)) next = withSquad(next, members, members[0]);
  }
  return next;
}

function readSetting(key, fallback) {
  try {
    return game.settings.get(MODULE_ID, key);
  } catch (_error) {
    return fallback;
  }
}

function lifecycleDiag(event, combat, state, extra = {}) {
  const lifecycle = state?.lifecycle;
  diag(event, {
    combatId: shortId(combat?.id),
    phase: state?.phase ?? lifecycle?.phase,
    round: state?.round ?? lifecycle?.round,
    phaseInstanceId: shortId(lifecycle?.phaseInstanceId),
    status: lifecycle?.status,
    revision: Number(state?.revision ?? 0),
    ...extra,
  });
}

/* -------------------------------------------- */
/*  Start / end boundary processing             */
/* -------------------------------------------- */

/**
 * Read the world setting live at the advancement boundary.
 * Exact registered key: guardIncompletePhase (default true).
 */
export function shouldGuardIncompletePhase() {
  try {
    return game.settings.get(MODULE_ID, SETTINGS.GUARD_INCOMPLETE_PHASE) === true;
  } catch (_error) {
    return true;
  }
}

function turnLifecycleAutomationMode() {
  try {
    return game.settings.get(MODULE_ID, SETTINGS.TURN_LIFECYCLE_AUTOMATION) ?? TURN_LIFECYCLE_AUTOMATION.NATIVE;
  } catch (_error) {
    return TURN_LIFECYCLE_AUTOMATION.NATIVE;
  }
}

function phaseLifecycleSummaryMode() {
  try {
    return game.settings.get(MODULE_ID, SETTINGS.PHASE_LIFECYCLE_SUMMARY) ?? PHASE_LIFECYCLE_SUMMARY.GM;
  } catch (_error) {
    return PHASE_LIFECYCLE_SUMMARY.GM;
  }
}

function guardIncompletePhaseEnabled() {
  return shouldGuardIncompletePhase();
}

function allowAdvanceWithoutProcessing() {
  try {
    return game.settings.get(MODULE_ID, SETTINGS.ALLOW_ADVANCE_WITHOUT_PROCESSING) !== false;
  } catch (_error) {
    return true;
  }
}

export function activationTimingMode() {
  try {
    return game.settings.get(MODULE_ID, SETTINGS.TIMING_MODE) === TIMING_MODES.PHASE
      ? TIMING_MODES.PHASE
      : TIMING_MODES.INDIVIDUAL;
  } catch (_error) {
    return TIMING_MODES.INDIVIDUAL;
  }
}

export function isActivationTrackingEnabled() {
  try {
    return game.settings.get(MODULE_ID, SETTINGS.TRACK_ACTIVATION_TIME) !== false;
  } catch (_error) {
    return true;
  }
}

function safeActivationLabel(combatant) {
  // Timing summaries are public chat: never reveal hidden or unidentified names.
  return publicCombatantName(combatant) || "Combatant";
}

function beginActivationObservation(state, combatant, now = Date.now()) {
  const next = structuredClone(state);
  const result = startActivationTiming(next.activationTiming, combatant?.id, {
    now,
    label: safeActivationLabel(combatant),
    // Phase mode times whole phases instead of individual activations.
    enabled: isActivationTrackingEnabled() && activationTimingMode() === TIMING_MODES.INDIVIDUAL,
  });
  next.activationTiming = result.timing;
  return next;
}

function finishActivationObservation(state, combatantId, now = Date.now()) {
  const next = structuredClone(state);
  const result = stopActivationTiming(next.activationTiming, combatantId, { now });
  next.activationTiming = result.timing;
  return next;
}

function finishAllActivationObservations(state, now = Date.now()) {
  const next = structuredClone(state);
  const result = stopAllActivationTiming(next.activationTiming, { now });
  next.activationTiming = result.timing;
  return { state: next, changed: result.changed, stopped: result.stopped };
}

function resolveCombatantForActivationTimer(combat, payload = {}) {
  if (payload.combatantId) {
    return getCombatant(combat, payload.combatantId);
  }
  const tokenId = payload.tokenId == null ? null : String(payload.tokenId);
  if (!tokenId) return null;
  return (
    [...(combat.combatants ?? [])].find(
      (combatant) =>
        String(combatant.tokenId ?? "") === tokenId ||
        String(combatant.token?.id ?? "") === tokenId,
    ) ?? null
  );
}

/**
 * GM-only observational timer toggle. Starts or pauses wall-clock timing without
 * claiming a turn, changing activeCombatantId, or invoking PF2e Start/End.
 */
async function toggleActivationTimer(combat, state, payload, requestUser) {
  if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
  if (!isActivationTrackingEnabled()) {
    throw new Error(localize("NDI.Error.ActivationTimerTrackingOff"));
  }
  const combatant = resolveCombatantForActivationTimer(combat, payload);
  if (!combatant || isUnavailable(combatant)) {
    throw new Error(localize("NDI.Error.ActivationTimerNoCombatant"));
  }

  const live = getState(combat) ?? state;
  const record = live.activationTiming?.records?.[combatant.id];
  const running = record?.activeSince != null;
  let next;
  if (running) {
    next = finishActivationObservation(live, combatant.id);
    await persistState(combat, next, "activation-timer-toggle-stop");
    notify("info", localize("NDI.Notify.ActivationTimerStopped", { name: combatantName(combatant) }));
    return { ok: true, running: false, combatantId: combatant.id };
  }

  next = beginActivationObservation(live, combatant);
  await persistState(combat, next, "activation-timer-toggle-start");
  notify("info", localize("NDI.Notify.ActivationTimerStarted", { name: combatantName(combatant) }));
  return { ok: true, running: true, combatantId: combatant.id };
}

function refreshActivationSummaryLabels(state, combat) {
  const next = structuredClone(state);
  for (const [combatantId, record] of Object.entries(next.activationTiming?.records ?? {})) {
    const live = getCombatant(combat, combatantId);
    if (live) record.label = safeActivationLabel(live);
    else if (!record.label) record.label = "Removed Combatant";
  }
  return next;
}

function phaseDisplayLabel(phase) {
  const key = {
    [PHASES.INITIATIVE]: "NDI.Phase.Initiative",
    [PHASES.VANGUARD]: "NDI.Phase.Vanguard",
    [PHASES.ENEMY]: "NDI.Phase.Enemy",
    [PHASES.REARGUARD]: "NDI.Phase.Rearguard",
    [PHASES.HAZARD]: "NDI.Phase.Hazard",
  }[phase];
  return key ? localize(key) : String(phase ?? "");
}

/**
 * One start-of-turn summary line, kept in two forms: the GM's (real name) and
 * the public one (masked name, or null for a hidden combatant).
 */
function summaryLine(key, combatant) {
  return {
    gm: localize(key, { name: escapeHTML(combatantName(combatant)) }),
    public: combatant?.hidden ? null : localize(key, { name: escapeHTML(publicCombatantName(combatant)) }),
  };
}

function summaryBody(state, lines) {
  const label = phaseDisplayLabel(state.phase);
  return `<h3>${escapeHTML(localize("NDI.Lifecycle.Summary.Begins", { phase: label }))}</h3><p>${escapeHTML(localize("NDI.Lifecycle.Summary.StartEffects"))}</p><ul>${lines
    .map((line) => `<li>${line}</li>`)
    .join("")}</ul>`;
}

async function maybePostPhaseLifecycleSummary(combat, state, lines) {
  const mode = phaseLifecycleSummaryMode();
  if (mode === PHASE_LIFECYCLE_SUMMARY.OFF || !lines?.length) return;
  if (mode === PHASE_LIFECYCLE_SUMMARY.GM) {
    await createGmOnlyChat(summaryBody(state, lines.map((line) => line.gm)));
    return;
  }
  const visible = lines.map((line) => line.public).filter(Boolean);
  if (visible.length) await publicChat(summaryBody(state, visible));
  // Hidden combatants still get their line, for the GM's eyes only.
  if (visible.length < lines.length) {
    await createGmOnlyChat(summaryBody(state, lines.filter((line) => !line.public).map((line) => line.gm)));
  }
}

async function processSourceLinkedBoundarySafely(combat, state, combatantId, kind) {
  try {
    return (await processSourceLinkedBoundary(combat, state, combatantId, kind)).state;
  } catch (error) {
    console.error(`${MODULE_ID} | source-linked boundary needs review`, {
      combatId: shortId(combat?.id),
      combatantId: shortId(combatantId),
      reason: error?.message ?? "source-link-boundary-failed",
    });
    try {
      await reconcileSourceLinkedCombat(combat, { reason: "boundary-failed", alreadyQueued: true });
    } catch (_reconcileError) {
      // Native PF2e Start/End remains authoritative and must still proceed.
    }
    return getState(combat) ?? state;
  }
}

function reviewAdministrativeSourceLinks(
  state,
  combatantIds,
  reason,
  boundaries = Object.values(SOURCE_LINK_BOUNDARY),
) {
  const next = structuredClone(state);
  for (const combatantId of new Set((combatantIds ?? []).map(String))) {
    next.sourceLinkedTiming = reviewSourceLinkedAdministrativeBoundary(
      next.sourceLinkedTiming,
      { combatantId, round: next.round, boundaries, reason },
    );
  }
  return next;
}

async function runStartBoundary(
  combat,
  state,
  { onlyFailedOrInterrupted = false, onlyCombatantIds = null } = {},
) {
  let next = beginStartBoundary(state);
  await persistState(combat, next, "phase-start-begin");
  lifecycleDiag("phase-start-begin", combat, next);
  emitPhaseLifecycleStarted(combat, next);

  let candidates = startCandidates(next.lifecycle, { onlyFailedOrInterrupted });
  if (Array.isArray(onlyCombatantIds) && onlyCombatantIds.length) {
    const allow = new Set(onlyCombatantIds.map(String));
    candidates = candidates.filter((id) => allow.has(String(id)));
  }
  let anyFailed = false;
  const summaryLines = [];
  const automation = turnLifecycleAutomationMode();

  for (const combatantId of candidates) {
    // Re-read live state for phaseInstanceId / presence guards.
    const live = getState(combat) ?? next;
    if (live.lifecycle?.phaseInstanceId !== next.lifecycle.phaseInstanceId) {
      lifecycleDiag("lifecycle-interrupted", combat, live, { reason: "instance-mismatch" });
      break;
    }
    if (!getCombatant(combat, combatantId)) {
      next = markCombatantStartResult(next, combatantId, {
        ok: false,
        skipped: true,
        reason: "removed-combatant",
      });
      await persistState(combat, next, "combatant-start-skipped");
      continue;
    }
    const priorStatus = next.lifecycle.turns?.[combatantId]?.startStatus;
    if (priorStatus === BOUNDARY_STATUS.COMPLETED || priorStatus === BOUNDARY_STATUS.SKIPPED) {
      continue;
    }

    // Honor PF2e same-round guards (e.g. Delay to Rearguard after Vanguard start).
    const liveCombatant = getCombatant(combat, combatantId);
    const roundOfLastTurn = Number(liveCombatant?.roundOfLastTurn ?? liveCombatant?.flags?.pf2e?.roundOfLastTurn ?? NaN);
    if (Number.isFinite(roundOfLastTurn) && roundOfLastTurn === Number(next.round ?? combat.round)) {
      next = markCombatantStartResult(next, combatantId, { ok: true });
      next = await expireDefensesForCombatant(combat, next, combatantId);
      await persistState(combat, next, "combatant-start-already");
      emitCombatantTurnReady(combat, next, combatantId);
      lifecycleDiag("combatant-start-complete", combat, next, {
        combatantId: shortId(combatantId),
        reason: "already-started-this-round",
      });
      continue;
    }

    next = markCombatantStartProcessing(next, combatantId);
    await persistState(combat, next, "combatant-start-processing");
    emitCombatantTurnStarted(combat, next, combatantId);
    lifecycleDiag("combatant-start-begin", combat, next, {
      combatantId: shortId(combatantId),
      boundary: "start",
    });

    let result = { ok: true, nativeMethod: null, reason: null };
    if (automation === TURN_LIFECYCLE_AUTOMATION.NATIVE) {
      result = await processStartTurn(combat, combatantId);
    } else if (automation === TURN_LIFECYCLE_AUTOMATION.REMINDERS) {
      summaryLines.push(
        summaryLine("NDI.Lifecycle.Summary.ReminderStart", liveCombatant),
      );
      result = { ok: true, nativeMethod: "reminder", reason: null };
    } else {
      result = { ok: true, nativeMethod: "tracking-only", reason: null };
    }

    if (result.ok) {
      next = await processSourceLinkedBoundarySafely(combat, next, combatantId, "start");
      next = markCombatantStartResult(next, combatantId, { ok: true });
      next = await expireDefensesForCombatant(combat, next, combatantId);
      emitCombatantTurnReady(combat, next, combatantId);
      if (automation === TURN_LIFECYCLE_AUTOMATION.NATIVE) {
        summaryLines.push(
          summaryLine("NDI.Lifecycle.Summary.StartProcessed", liveCombatant),
        );
      }
      lifecycleDiag("combatant-start-complete", combat, next, {
        combatantId: shortId(combatantId),
        nativeMethod: result.nativeMethod,
      });
    } else {
      anyFailed = true;
      if (result.nativeMethod) {
        next = reviewAdministrativeSourceLinks(
          next,
          [combatantId],
          "native-start-ambiguous",
          [SOURCE_LINK_BOUNDARY.SOURCE_START, SOURCE_LINK_BOUNDARY.TARGET_START],
        );
      }
      next = markCombatantStartResult(next, combatantId, {
        ok: false,
        reason: adapterReasonMessage(result),
      });
      emitLifecycleReview(combat, next, combatantId, "start");
      summaryLines.push(
        summaryLine("NDI.Lifecycle.Summary.StartReview", liveCombatant),
      );
      lifecycleDiag("combatant-start-failed", combat, next, {
        combatantId: shortId(combatantId),
        reason: adapterReasonMessage(result),
      });
    }
    await persistState(combat, next, result.ok ? "combatant-start-complete" : "combatant-start-failed");
    // Continue siblings — one failure must not freeze the entire phase.
  }

  next = completeStartBoundary(next, { error: false });
  const reconciled = reconcileTimingState(combat, next, { reason: "phase-open" });
  next = reconciled.state;
  await persistState(combat, next, "phase-open");
  lifecycleDiag("phase-open", combat, next, {
    timingGate: Boolean(next.lifecycle?.timing?.priorityGate?.active),
    adapterFailures: reconciled.adapterFailures,
    anyFailed,
  });
  if (anyFailed) {
    notify("warn", localize("NDI.Lifecycle.StartReviewNeeded"));
  }
  if (reconciled.adapterFailures > 0) {
    notify("warn", localize("NDI.Timing.AdapterWarning"));
  }
  await maybePostPhaseLifecycleSummary(combat, next, summaryLines);
  return next;
}

/**
 * Run native end-of-turn for one combatant (authoritative GM). Idempotent.
 */
async function processIndividualEndTurn(combat, state, combatantId, { userId = null } = {}) {
  let next = state;
  const id = String(combatantId);
  const turn = next.lifecycle?.turns?.[id];
  if (!turn) return { state: next, ok: false, reason: "missing-turn" };
  if (turn.endStatus === BOUNDARY_STATUS.COMPLETED || turn.endStatus === BOUNDARY_STATUS.SKIPPED) {
    if (turn.reopened) {
      const closed = markTurnEnded(next, id, { userId });
      next = closed.changed ? applyEndTurnTiming(closed.state, id) : next;
      next = finishActivationObservation(next, id);
      await persistState(combat, next, "reopened-turn-closed");
      emitCombatantTurnEnded(combat, next, id);
      return { state: next, ok: true, reason: "settled-boundary-preserved" };
    }
    return { state: next, ok: true, reason: "already-complete" };
  }

  const liveCombatant = getCombatant(combat, id);
  const roundOfLastEnd = Number(liveCombatant?.flags?.pf2e?.roundOfLastTurnEnd ?? NaN);
  const endRound = Number(next.round ?? combat.round);
  if (Number.isFinite(roundOfLastEnd) && roundOfLastEnd === endRound) {
    next = markCombatantEndResult(next, id, { ok: true });
    const marked = markTurnEnded(next, id, { userId });
    next = marked.changed ? applyEndTurnTiming(marked.state, id) : next;
    next = finishActivationObservation(next, id);
    await persistState(combat, next, "combatant-end-already");
    emitCombatantTurnEnded(combat, next, id);
    return { state: next, ok: true, reason: "already-ended-this-round" };
  }

  next = markCombatantEndProcessing(next, id);
  await persistState(combat, next, "combatant-end-processing");
  emitCombatantTurnEnding(combat, next, id);

  const automation = turnLifecycleAutomationMode();
  let result = { ok: true, nativeMethod: "tracking-only", reason: null };
  if (automation === TURN_LIFECYCLE_AUTOMATION.NATIVE) {
    result = await processEndTurn(combat, id, { round: next.round });
  } else if (automation === TURN_LIFECYCLE_AUTOMATION.REMINDERS) {
    notify("info", localize("NDI.Lifecycle.ReminderEnd", { name: combatantName(liveCombatant) }));
    result = { ok: true, nativeMethod: "reminder", reason: null };
  }

  if (!result.ok) {
    if (result.nativeMethod) {
      next = reviewAdministrativeSourceLinks(
        next,
        [id],
        "native-end-ambiguous",
        [SOURCE_LINK_BOUNDARY.SOURCE_END, SOURCE_LINK_BOUNDARY.TARGET_END],
      );
    }
    next = markCombatantEndResult(next, id, { ok: false, reason: adapterReasonMessage(result) });
    await persistState(combat, next, "combatant-end-failed");
    emitLifecycleReview(combat, next, id, "end");
    return { state: next, ok: false, reason: adapterReasonMessage(result) };
  }

  next = await processSourceLinkedBoundarySafely(combat, next, id, "end");

  next = markCombatantEndResult(next, id, { ok: true });
  const after = next.lifecycle?.turns?.[id];
  if (after && !after.ended && !after.skipped) {
    const marked = markTurnEnded(next, id, { userId });
    next = marked.changed ? applyEndTurnTiming(marked.state, id) : next;
  } else {
    // Legacy ended-without-endStatus (or already flagged): sync phase COMPLETE when all resolved.
    const progress = lifecycleProgress(next.lifecycle);
    if (progress.complete && next.lifecycle.status === LIFECYCLE_STATUS.OPEN) {
      next = structuredClone(next);
      next.lifecycle.status = LIFECYCLE_STATUS.COMPLETE;
    }
  }
  // Close only after the authoritative End workflow succeeds. Failed or
  // ambiguous native processing keeps the active segment running for review.
  next = finishActivationObservation(next, id);
  await persistState(combat, next, "combatant-end-complete");
  emitCombatantTurnEnded(combat, next, id);
  return { state: next, ok: true, reason: null };
}

/**
 * Formal phase-leave bookkeeping only — does not invoke PF2e end-of-turn.
 * Individual End Turn (or Process Remaining) owns native end processing.
 */
async function finalizePhaseLeave(combat, state, { forced = false } = {}) {
  let next = beginEndBoundary(state, { forced });
  const leftovers = endCandidates(next.lifecycle);
  for (const id of leftovers) {
    next = markCombatantEndResult(next, id, {
      ok: false,
      skipped: true,
      reason: forced ? "advance-without-processing" : "phase-leave-settled",
    });
  }
  next = completeEndBoundary(next, { error: false });
  await persistState(combat, next, "phase-ended");
  lifecycleDiag("phase-ended", combat, next, { forced: Boolean(forced) });
  return { state: next, ok: true };
}

/** Recovery path for failed individual ends — still may invoke native end once. */
async function runEndBoundary(
  combat,
  state,
  { onlyFailedOrInterrupted = false, onlyCombatantIds = null, forced = false } = {},
) {
  let next = beginEndBoundary(state, { forced });
  await persistState(combat, next, "phase-end-begin");
  lifecycleDiag("phase-end-begin", combat, next, { forced: Boolean(forced) });

  let candidates = endCandidates(next.lifecycle, { onlyFailedOrInterrupted });
  if (Array.isArray(onlyCombatantIds) && onlyCombatantIds.length) {
    const allow = new Set(onlyCombatantIds.map(String));
    candidates = candidates.filter((id) => allow.has(String(id)));
  }
  let failed = false;

  for (const combatantId of candidates) {
    const live = getState(combat) ?? next;
    if (live.lifecycle?.phaseInstanceId !== next.lifecycle.phaseInstanceId) {
      lifecycleDiag("lifecycle-interrupted", combat, live, { reason: "instance-mismatch" });
      break;
    }
    if (!getCombatant(combat, combatantId)) {
      next = markCombatantEndResult(next, combatantId, {
        ok: false,
        skipped: true,
        reason: "removed-combatant",
      });
      next = finishActivationObservation(next, combatantId);
      await persistState(combat, next, "combatant-end-skipped");
      continue;
    }
    const priorStatus = next.lifecycle.turns?.[combatantId]?.endStatus;
    if (priorStatus === BOUNDARY_STATUS.COMPLETED || priorStatus === BOUNDARY_STATUS.SKIPPED) {
      continue;
    }

    const liveCombatant = getCombatant(combat, combatantId);
    const roundOfLastEnd = Number(liveCombatant?.flags?.pf2e?.roundOfLastTurnEnd ?? NaN);
    const endRound = Number(next.round ?? combat.round);
    if (Number.isFinite(roundOfLastEnd) && roundOfLastEnd === endRound) {
      next = markCombatantEndResult(next, combatantId, { ok: true });
      next = finishActivationObservation(next, combatantId);
      await persistState(combat, next, "combatant-end-already");
      lifecycleDiag("combatant-end-complete", combat, next, {
        combatantId: shortId(combatantId),
        reason: "already-ended-this-round",
      });
      continue;
    }

    next = markCombatantEndProcessing(next, combatantId);
    await persistState(combat, next, "combatant-end-processing");
    lifecycleDiag("combatant-end-begin", combat, next, {
      combatantId: shortId(combatantId),
      boundary: "end",
    });

    const result = await processEndTurn(combat, combatantId, { round: next.round });
    if (result.ok) {
      next = await processSourceLinkedBoundarySafely(combat, next, combatantId, "end");
      next = markCombatantEndResult(next, combatantId, { ok: true });
      next = finishActivationObservation(next, combatantId);
      lifecycleDiag("combatant-end-complete", combat, next, {
        combatantId: shortId(combatantId),
        nativeMethod: result.nativeMethod,
      });
    } else {
      failed = true;
      if (result.nativeMethod) {
        next = reviewAdministrativeSourceLinks(
          next,
          [combatantId],
          "native-end-ambiguous",
          [SOURCE_LINK_BOUNDARY.SOURCE_END, SOURCE_LINK_BOUNDARY.TARGET_END],
        );
      }
      next = markCombatantEndResult(next, combatantId, {
        ok: false,
        reason: adapterReasonMessage(result),
      });
      emitLifecycleReview(combat, next, combatantId, "end");
      lifecycleDiag("combatant-end-failed", combat, next, {
        combatantId: shortId(combatantId),
        reason: adapterReasonMessage(result),
      });
    }
    await persistState(combat, next, result.ok ? "combatant-end-complete" : "combatant-end-failed");

    if (failed) break;
  }

  if (failed) {
    next = completeEndBoundary(next, { error: true });
    await persistState(combat, next, "phase-end-error");
    lifecycleDiag("lifecycle-error", combat, next, { boundary: "end" });
    notify("error", localize("NDI.Lifecycle.EndFailed"));
    return { state: next, ok: false };
  }

  // A conservative retry may intentionally leave ambiguous Interrupted/threw
  // entries in Review. Never declare the phase end complete in that case.
  if (Array.isArray(onlyCombatantIds) && endCandidates(next.lifecycle).length > 0) {
    next = structuredClone(next);
    next.lifecycle.status = LIFECYCLE_STATUS.ERROR;
    next.lifecycle.end.status = BOUNDARY_STATUS.FAILED;
    next.lifecycle.end.completedAt = Date.now();
    await persistState(combat, next, "phase-end-review-remains");
    return { state: next, ok: false };
  }

  next = completeEndBoundary(next, { error: false });
  await persistState(combat, next, "phase-ended");
  lifecycleDiag("phase-ended", combat, next);
  return { state: next, ok: true };
}

/**
 * Enter a lifecycle phase: snapshot roster, run starts, open for play.
 */
function lateArrivalDescriptors(combat) {
  return [...combat.combatants]
    .filter((combatant) => combatant?.id)
    .map((combatant) => ({
      id: combatant.id,
      side: combatantSide(combatant),
      available: !isUnavailable(combatant),
      hidden: Boolean(combatant.hidden),
    }));
}

async function noticeLateArrivals(combat, placed, joined) {
  const names = (ids) => ids
    .map((id) => getCombatant(combat, id))
    .filter(Boolean)
    .map((combatant) => escapeHTML(combatantName(combatant)))
    .join(", ");
  const lines = [];
  if (placed.length) lines.push(localize("NDI.LateJoin.PlacedRearguard", { names: names(placed) }));
  if (joined.length) lines.push(localize("NDI.LateJoin.JoinedPhase", { names: names(joined) }));
  if (!lines.length) return;
  lines.push(localize("NDI.LateJoin.EditHint"));
  try {
    await createGmOnlyChat(lines.map((line) => `<p>${line}</p>`).join(""));
  } catch (_error) {
    // Notice only.
  }
}

/**
 * Primary GM: give mid-round arrivals a lane (see placeLateArrivals) and add
 * anyone whose lane is the open phase to its roster. Safe to call repeatedly.
 */
export async function reconcileLateArrivals(combat = getCombat(), { reason = "late-arrival" } = {}) {
  if (!isPrimaryGM() || !combat) return;
  return runCombatMutation(combat.id, async () => {
    const state = getState(combat);
    if (!state?.enabled || !isLifecyclePhase(state.phase)) return;
    if (![LIFECYCLE_STATUS.OPEN, LIFECYCLE_STATUS.COMPLETE].includes(state.lifecycle?.status)) return;
    const grouped = withAutomaticGroups(combat, state);
    const result = placeLateArrivals(grouped, lateArrivalDescriptors(combat));
    if (!result.placed.length && !result.joined.length) {
      if (grouped !== state) await persistState(combat, grouped, `${reason}-groups`);
      return;
    }
    let next = result.state;
    await persistState(combat, next, reason);
    if (result.joined.length) {
      next = reconcileTimingState(combat, next, { reason }).state;
      await persistState(combat, next, `${reason}-timing`);
    }
    await noticeLateArrivals(combat, result.placed, result.joined);
  });
}

/** Drop the "reaction used" marks for these combatants. */
export function withReactionsRestored(reactionsUsed, combatantIds) {
  const next = { ...(reactionsUsed ?? {}) };
  for (const id of combatantIds ?? []) delete next[String(id)];
  return next;
}

/** Owner or GM marks a combatant's reaction as used / ready. */
/** GM grouping: companions under a master, enemies into squads. */
async function changeGroups(combat, state, payload, requestUser) {
  if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
  const live = getState(combat) ?? state;
  const need = (id) => {
    const combatant = getCombatant(combat, id);
    if (!combatant) throw new Error(localize("NDI.Error.CannotAct"));
    return combatant;
  };
  let next;
  let label;
  switch (payload.type) {
    case REQUESTS.GROUP_COMPANION: {
      const companion = need(payload.combatantId);
      const master = need(payload.leaderId);
      if (companion.id === master.id || combatantSide(master) !== "party") throw new Error(localize("NDI.Group.InvalidMaster"));
      next = withCompanionLink(live, companion.id, master.id);
      label = `Link ${companion.id} to ${master.id}`;
      break;
    }
    case REQUESTS.GROUP_SQUAD: {
      const members = [...new Set((payload.combatantIds ?? []).map(String))]
        .map((id) => getCombatant(combat, id))
        .filter((combatant) => combatant && combatantSide(combatant) !== "party" && linkFor(live, combatant.id)?.kind !== LINK_KINDS.COMPANION);
      if (members.length < 2) throw new Error(localize("NDI.Group.NeedTwo"));
      const leader = members.find((combatant) => combatant.id === String(payload.leaderId)) ?? members[0];
      next = withSquad(live, members.map((combatant) => combatant.id), leader.id);
      label = `Squad ${leader.id}`;
      break;
    }
    case REQUESTS.GROUP_UNLINK:
      need(payload.combatantId);
      next = withoutLink(live, payload.combatantId);
      label = `Ungroup ${payload.combatantId}`;
      break;
    case REQUESTS.GROUP_SPLIT:
      need(payload.combatantId);
      next = withoutSquad(live, payload.combatantId);
      label = `Split squad ${payload.combatantId}`;
      break;
    case REQUESTS.GROUP_IDENTICAL: {
      const groups = identicalEnemyGroups(combat, live);
      if (!groups.length) {
        notify("info", localize("NDI.Group.NoneIdentical"));
        return;
      }
      next = live;
      for (const members of groups) next = withSquad(next, members, members[0]);
      label = "Group identical enemies";
      break;
    }
    default:
      return;
  }
  const withUndo = withHistory(live, label);
  await persistState(combat, { ...withUndo, links: next.links ?? {}, unlinked: next.unlinked ?? {} }, "groups");
}

async function toggleReaction(combat, state, payload, requestUser) {
  const combatant = getCombatant(combat, payload.combatantId);
  if (!combatant) throw new Error(localize("NDI.Error.CannotAct"));
  if (!requestUser.isGM && !userCanOwnCombatant(requestUser, combatant)) {
    throw new Error(localize("NDI.Error.NotOwner"));
  }
  const reactionsUsed = { ...(state.reactionsUsed ?? {}) };
  const used = payload.used ?? !reactionsUsed[combatant.id];
  if (used) reactionsUsed[combatant.id] = true;
  else delete reactionsUsed[combatant.id];
  await persistState(combat, { ...state, reactionsUsed }, "reaction-toggle");
}

async function enterLifecyclePhase(combat, state, targetPhase) {
  // Anyone still unrolled acts in Rearguard rather than silently skipping the round.
  const late = placeLateArrivals({ ...state, phase: targetPhase }, lateArrivalDescriptors(combat), { joinOpenPhase: false });
  if (late.placed.length) {
    state = { ...late.state, phase: state.phase };
    void noticeLateArrivals(combat, late.placed, []);
  }
  const roster = snapshotRoster(combat, state, targetPhase);
  let next = withHistory(state, `Enter ${targetPhase} phase`);
  next.phase = targetPhase;
  next.activeCombatantId = null;
  if (targetPhase === PHASES.ENEMY) {
    next.enemyPhaseSerial = Number(next.enemyPhaseSerial || 0) + 1;
  }
  if (state.phase === PHASES.INITIATIVE) {
    next.initialInitiativePending = false;
    next.promptOpen = false;
  }

  const lifecycle = createLifecycle({
    phase: targetPhase,
    round: next.round,
    roster,
  });
  next.lifecycle = lifecycle;
  next.lifecycle.status = LIFECYCLE_STATUS.PREPARING;
  // Start of turn: everyone acting in this phase gets their reaction back.
  next.reactionsUsed = withReactionsRestored(next.reactionsUsed, roster);
  if (targetPhase === PHASES.REARGUARD) {
    next = hydrateDelayedTurns(next);
  }

  await clearNativeTurn(combat);
  await persistState(combat, next, "phase-lifecycle-created");
  lifecycleDiag("phase-lifecycle-created", combat, next, {
    roster: roster.length,
  });
  lifecycleDiag("phase-roster-snapshotted", combat, next, {
    roster: roster.map(shortId).join(","),
  });

  next = await runStartBoundary(combat, next);
  return next;
}

/**
 * Full phase transition transaction (authoritative GM only).
 */
async function transitionToPhase(combat, state, targetPhase, options = {}) {
  const lockKey = combat.id;
  if (phaseTransitionLocks.has(lockKey)) {
    return phaseTransitionLocks.get(lockKey);
  }

  const run = (async () => {
    try {
      let next = state;
      const processRemaining = Boolean(options.processRemaining);
      const force = Boolean(options.force);

      // No hazards, no Hazard phase: Rearguard leads straight to the next round.
      if (targetPhase === PHASES.HAZARD && !combatHasHazards(combat, state)) {
        targetPhase = PHASES.INITIATIVE;
      }

      // A delayed current-round turn must be represented in Rearguard's
      // lifecycle before it closes. Corrupt/orphaned snapshots fail closed;
      // Guard Off may settle them only through the existing safe-skip policy.
      if (state.phase === PHASES.REARGUARD && [PHASES.HAZARD, PHASES.INITIATIVE].includes(targetPhase)) {
        const unresolved = unresolvedDelayedTurnIds(state);
        const roster = new Set(state.lifecycle?.roster ?? []);
        const orphaned = unresolved.filter((id) => !roster.has(id));
        if (orphaned.length > 0 && shouldGuardIncompletePhase() && !force) {
          lifecycleDiag("round-advance-delayed-review", combat, state, {
            combatants: orphaned.map(shortId).join(","),
          });
          notify("warn", localize("NDI.Lifecycle.DelayedReviewRequired"));
          return state;
        }
        if (orphaned.length > 0 && (!shouldGuardIncompletePhase() || force)) {
          next = skipUnresolvedDelayedTurns(next).state;
          next = reviewAdministrativeSourceLinks(
            next,
            orphaned,
            "orphaned-delayed-skip",
            [SOURCE_LINK_BOUNDARY.SOURCE_END, SOURCE_LINK_BOUNDARY.TARGET_END],
          );
        }
      }

      // Leaving a lifecycle phase: individual End Turn owns native end.
      // Phase leave only finalizes bookkeeping unless Process Remaining / skip is requested.
      if (isLifecyclePhase(state.phase) && state.lifecycle) {
        const lc = state.lifecycle;
        const endDone =
          lc.status === LIFECYCLE_STATUS.ENDED || lc.end?.status === BOUNDARY_STATUS.COMPLETED;

        if (!endDone) {
          if (
            [LIFECYCLE_STATUS.STARTING, LIFECYCLE_STATUS.PREPARING, LIFECYCLE_STATUS.ENDING].includes(
              lc.status,
            )
          ) {
            notify("warn", localize("NDI.Lifecycle.TransitionBusy"));
            return state;
          }
          if (lc.status === LIFECYCLE_STATUS.ERROR || lc.status === LIFECYCLE_STATUS.INTERRUPTED) {
            notify("warn", localize("NDI.Lifecycle.ManualReviewRequired"));
            return state;
          }

          const ready = phaseAdvanceReady(lc, { combatantIds: combatantIdList(combat) });
          const guardEnabled = shouldGuardIncompletePhase();

          // Guard Incomplete Phase = false: never block; skip pending ends; advance immediately.
          if (!ready && !force && !processRemaining && !guardEnabled) {
            const skipped = skipRemainingTurns(next, {
              userId: game.user.id,
              reason: "guard-disabled-advance",
            });
            next = skipped.state;
            const pending = skipPendingEnds(next, { reason: "guard-disabled-advance" });
            next = pending.state;
            next = reviewAdministrativeSourceLinks(
              next,
              [...skipped.skipped, ...pending.skipped],
              "guard-disabled-advance",
            );
            lifecycleDiag("phase-advanced-unguarded", combat, next, {
              skipped: skipped.skipped.length,
              endsSkipped: pending.skipped.length,
            });
          } else if (!ready && !force && !processRemaining && guardEnabled) {
            // Incomplete with guard on: never warn-and-return as the only path.
            // UI should open the dialog; if SET_PHASE arrives here, refuse without trapping
            // (clients must use Process Remaining or Force Advance).
            const progress = lifecycleProgress(lc, { combatantIds: combatantIdList(combat) });
            notify(
              "warn",
              localize("NDI.Lifecycle.CannotAdvanceUseDialog", {
                count: progress.remaining.length,
              }),
            );
            return state;
          }

          if (processRemaining) {
            const roster = [...(next.lifecycle?.roster ?? [])];
            for (const combatantId of roster) {
              const turn = next.lifecycle?.turns?.[combatantId];
              if (!turn) continue;
              if (turn.endStatus === BOUNDARY_STATUS.COMPLETED || turn.endStatus === BOUNDARY_STATUS.SKIPPED) {
                continue;
              }
              const processed = await processIndividualEndTurn(combat, next, combatantId, {
                userId: game.user.id,
              });
              next = processed.state;
              if (!processed.ok) {
                notify("error", localize("NDI.Lifecycle.ProcessRemainingFailed"));
                return next;
              }
            }
            if (!phaseAdvanceReady(next.lifecycle, { combatantIds: combatantIdList(combat) })) {
              notify("warn", localize("NDI.Lifecycle.ProcessRemainingIncomplete"));
              return next;
            }
          } else if (force) {
            // Explicit GM Advance Without Processing — always available to primary GM.
            const skipped = skipRemainingTurns(next, { userId: game.user.id });
            next = skipped.state;
            const pending = skipPendingEnds(next, { reason: "advance-without-processing" });
            next = pending.state;
            next = reviewAdministrativeSourceLinks(
              next,
              [...skipped.skipped, ...pending.skipped],
              "advance-without-processing",
            );
            lifecycleDiag("phase-force-advanced", combat, next, {
              skipped: skipped.skipped.length,
              endsSkipped: pending.skipped.length,
            });
          }

          if (state.phase === PHASES.ENEMY && targetPhase !== PHASES.ENEMY) {
            next = await expireDueRaisedShields(combat, next);
          }

          const leave = await finalizePhaseLeave(combat, next, { forced: force });
          next = leave.state;
          if (!leave.ok) return next;
        } else if (state.phase === PHASES.ENEMY && targetPhase !== PHASES.ENEMY) {
          next = await expireDueRaisedShields(combat, next);
        }

        // An approved phase leave cannot carry a running observational timer
        // into waiting time. This does not settle or fabricate lifecycle work.
        const closedTiming = finishAllActivationObservations(next);
        next = closedTiming.state;
        if (closedTiming.changed) {
          await persistState(combat, next, "phase-activation-timing-closed");
        }
      }

      // Enter next phase.
      if (targetPhase === PHASES.INITIATIVE) {
        next = beginRoundTransition(next);
        // beginRoundTransition already increments round and clears lifecycle.
        await mustUpdateCombat(combat, { round: next.round, turn: null });
        await resetPartyNativeInitiative(combat);
        await persistState(combat, next, "phase-change-initiative");
        lifecycleDiag("phase-change-complete", combat, next);
        await publicChat(`<h3>${escapeHTML(localize("NDI.Chat.RoundPhase", { round: next.round, phase: phaseDisplayLabel(PHASES.INITIATIVE) }))}</h3>`);
        return next;
      }

      if (isLifecyclePhase(targetPhase)) {
        next = await enterLifecyclePhase(combat, next, targetPhase);
        await publicChat(`<h3>${escapeHTML(localize("NDI.Chat.RoundPhase", { round: next.round, phase: phaseDisplayLabel(targetPhase) }))}</h3>`);
        return next;
      }

      next = setPhase(next, targetPhase);
      await clearNativeTurn(combat);
      await persistState(combat, next, "phase-change");
      return next;
    } finally {
      phaseTransitionLocks.delete(lockKey);
    }
  })();

  phaseTransitionLocks.set(lockKey, run);
  return run;
}

/* -------------------------------------------- */
/*  Core request handlers                       */
/* -------------------------------------------- */

async function startDynamicInitiative(payload = {}) {
  const combat = await ensureCombat();
  if (!combat) return;
  const existing = getState(combat);
  if (existing?.enabled) {
    notify("info", localize("NDI.Notify.AlreadyActive"));
    return;
  }

  const state = createState({
    round: Math.max(1, Number(combat.round || 1)),
    enemyDC: defaultEnemyDC(combat),
    suggestedSkill: "last-used",
  });
  const countdown = buildCountdownFromPrompt(payload.countdownLabel, payload.countdownRounds, {
    currentRound: state.round,
    userId: game.user?.id ?? null,
  });
  if (countdown) state.countdown = countdown;
  Object.assign(state, withAutomaticGroups(combat, state));

  await persistState(combat, state, "start");
  await mustUpdateCombat(combat, { round: state.round, turn: null });
  await resetPartyNativeInitiative(combat);
  await gmOnlyChat(
    `<h3>${localize("NDI.Chat.StartedTitle")}</h3><p>${localize("NDI.Chat.StartedBody")}</p>`,
  );
}

async function setCountdown(combat, state, payload, requestUser) {
  if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
  const live = getState(combat) ?? state;
  let next = withHistory(live, "Set encounter countdown");
  if (payload.clear) {
    next.countdown = null;
  } else {
    const rebuilt = rebuildCountdown(payload.label ?? live.countdown?.label, payload.rounds, {
      currentRound: live.round,
      userId: requestUser.id,
    });
    if (!rebuilt) throw new Error(localize("NDI.Countdown.Invalid"));
    next.countdown = rebuilt;
  }
  await persistState(combat, next, "countdown-set");
}

async function clearCountdown(combat, state, payload, requestUser) {
  return setCountdown(combat, state, { ...payload, clear: true }, requestUser);
}

async function promptInitiative(combat, state) {
  if (state.phase !== PHASES.INITIATIVE) {
    notify("warn", localize("NDI.Notify.PromptOnlyInitiative"));
    return;
  }

  const next = withHistory(withAutomaticGroups(combat, state), "Prompt initiative");
  next.schema = 7;
  for (const combatantId of Object.keys(next.results ?? {})) {
    if (!resultForCurrentRound(next, combatantId)) delete next.results[combatantId];
  }
  next.promptId = foundry.utils.randomID();
  next.promptOpen = true;

  for (const combatant of combat.combatants) {
    if (combatantSide(combatant) !== "party" || isUnavailable(combatant)) continue;
    // Companions don't roll: they act with their master.
    if (isFollower(next, combatant.id)) continue;
    if (isUnconscious(combatant)) {
      next.results[combatant.id] = {
        total: null,
        skill: next.lastSkills?.[combatant.id] ?? "perception",
        label: "Unconscious",
        phase: PHASES.REARGUARD,
        round: Number(next.round ?? 1),
        forced: true,
        at: Date.now(),
      };
    }
  }

  await persistState(combat, next, "prompt-initiative");
  const prompt = {
    type: "show-initiative-prompt",
    combatId: combat.id,
    promptId: next.promptId,
    round: next.round,
    dc: next.enemyDC,
    suggestedSkill: next.suggestedSkill,
    initial: next.initialInitiativePending,
  };

  Hooks.callAll(`${MODULE_ID}.showPrompt`, prompt);
  game.socket.emit(SOCKET_NAME, prompt);
  await publicChat(
    `<h3>${escapeHTML(localize("NDI.Chat.InitiativeChecks", { round: next.round }))}</h3><p>${localize("NDI.Chat.RollAgainstDC", { dc: `<strong>${Number(next.enemyDC)}</strong>` })}</p>`,
  );
}

async function submitInitiativeResult(combat, state, payload, requestUser) {
  // Always re-read after the mutation queue so concurrent rolls see prior results.
  const liveCombat = game.combats?.get?.(combat.id) ?? combat;
  const liveState = getState(liveCombat) ?? state;

  if (liveState.phase !== PHASES.INITIATIVE || payload.promptId !== liveState.promptId) {
    throw new Error(localize("NDI.Error.PromptInactive"));
  }
  const combatant = getCombatant(liveCombat, payload.combatantId);
  if (!combatant || combatantSide(combatant) !== "party") throw new Error(localize("NDI.Error.InvalidPlayerCombatant"));
  if (!userCanOwnCombatant(requestUser, combatant)) throw new Error(localize("NDI.Error.NotOwner"));
  if (combatantPhase(liveState, combatant.id, "party") !== PLACEMENTS.PENDING) {
    throw new Error(localize("NDI.Error.InitiativeAlreadyResolved"));
  }

  const fromExploration = Boolean(payload.fromExploration) && Number(liveState.round ?? 1) === 1;
  const next = submitResult(liveState, combatant.id, {
    total: payload.total,
    skill: payload.skill,
    label: payload.label,
    remember: !fromExploration,
  });
  await persistState(liveCombat, next, "submit-roll");
  if (!fromExploration) {
    try {
      await combatant.actor?.setFlag?.(MODULE_ID, "lastInitiativeSkill", payload.skill);
    } catch (error) {
      debug("Unable to remember initiative skill on actor", error);
    }
  }

  const eligible = liveCombat.combatants.filter(
    (candidate) => combatantSide(candidate) === "party" && !isUnavailable(candidate) && !isFollower(next, candidate.id),
  );
  const complete = eligible.every(
    (candidate) => resultForCurrentRound(next, candidate.id) || isUnconscious(candidate),
  );
  if (complete) {
    notify("info", localize("NDI.Notify.ChecksComplete"));
    next.promptOpen = false;
    await persistState(liveCombat, next, "prompt-complete");
  }
}

async function changeDC(combat, state, payload) {
  const value = Math.max(0, Math.min(99, Number(payload.dc)));
  if (!Number.isFinite(value)) throw new Error(localize("NDI.Error.DcNumber"));
  let next = withHistory(state, `Change Enemy Initiative DC to ${value}`);
  next.enemyDC = value;
  next = reclassifyResults(next);
  await persistState(combat, next, "set-dc");
}

async function changeSuggestedSkill(combat, state, payload) {
  const next = withHistory(state, `Change suggested initiative skill to ${payload.skill}`);
  next.suggestedSkill = String(payload.skill || "last-used");
  await persistState(combat, next, "set-skill");
}

async function changePhase(combat, state, payload) {
  const target = payload.phase;
  if (target === state.phase) return;
  diag("phase-change-requested", {
    combatId: shortId(combat.id),
    phase: state.phase,
    target,
    revision: Number(state.revision ?? 0),
    combatants: combatantIdList(combat).length,
  });

  await transitionAndAutoAdvance(combat, state, target, { force: Boolean(payload.force) });
}

function canClaimInPhase(combatant, state) {
  if (state.phase === PHASES.ENEMY) return combatantSide(combatant) === "enemy";
  if (state.phase === PHASES.HAZARD) {
    return combatantPhase(state, combatant.id, combatantSide(combatant)) === PHASES.HAZARD;
  }
  if (![PHASES.VANGUARD, PHASES.REARGUARD].includes(state.phase)) return false;
  return combatantSide(combatant) === "party" && combatantPhase(state, combatant.id, "party") === state.phase;
}

function lifecycleAllowsActions(state) {
  const status = state.lifecycle?.status;
  // During preparing/starting/ending, do not allow claims or end-turn.
  if (!isLifecyclePhase(state.phase)) return true;
  return status === LIFECYCLE_STATUS.OPEN || status === LIFECYCLE_STATUS.COMPLETE;
}

async function claimTurn(combat, state, payload, requestUser) {
  const liveCombat = game.combats?.get?.(combat.id) ?? combat;
  const liveState = getState(liveCombat) ?? state;
  // A companion or squad member is claimed through its leader.
  const leaderId = leaderOf(liveState, payload.combatantId);
  if (leaderId !== String(payload.combatantId) && liveState.lifecycle?.roster?.includes(leaderId)
    && !isTurnEnded(liveState, leaderId)) {
    payload = { ...payload, combatantId: leaderId };
  }

  if (!lifecycleAllowsActions(liveState)) {
    throw new Error(localize("NDI.Lifecycle.NotOpen"));
  }
  const combatant = getCombatant(liveCombat, payload.combatantId);
  if (!combatant || isUnavailable(combatant)) throw new Error(localize("NDI.Error.CannotAct"));
  if (!canClaimInPhase(combatant, liveState)) throw new Error(localize("NDI.Error.NotEligible"));
  if (liveState.acted?.[combatant.id] || isTurnEnded(liveState, combatant.id)) {
    throw new Error(localize("NDI.Error.AlreadyActed"));
  }
  if (!requestUser.isGM && !userCanOwnCombatant(requestUser, combatant)) {
    throw new Error(localize("NDI.Error.NotOwner"));
  }
  if ([PHASES.ENEMY, PHASES.HAZARD].includes(liveState.phase) && !requestUser.isGM) throw new Error(localize("NDI.Error.GmOnlyEnemies"));

  let next = withHistory(liveState, `Activate ${combatantName(combatant)}`);
  // Free switching: pause the prior combatant's timer without ending their turn.
  // Jumping between portraits must not invoke PF2e End Turn or mark acted.
  if (next.activeCombatantId && next.activeCombatantId !== combatant.id) {
    next = finishActivationObservation(next, next.activeCombatantId);
  }
  next.activeCombatantId = combatant.id;
  // Canonical claim/activation is the sole timer start seam. Phase entry,
  // portrait token selection, reactions, Ready, and placement never call this.
  next = beginActivationObservation(next, combatant);
  await persistState(liveCombat, next, "claim-turn");
  // Native turn marker only (turnEvents suppressed) — lifecycle already ran at phase start.
  await setNativeTurn(liveCombat, combatant.id);
}

function isTurnEnded(state, combatantId) {
  const turn = state.lifecycle?.turns?.[combatantId];
  if (turn) return Boolean(turn.ended || turn.skipped);
  return Boolean(state.acted?.[combatantId]);
}

/**
 * One End Turn finishes the whole group: each companion or squad member in
 * the phase gets its own end-of-turn processing (PF2e effects, timers).
 */
async function endFollowerTurns(combat, state, leaderId, requestUser) {
  let next = state;
  for (const followerId of followersOf(next, leaderId)) {
    if (!next.lifecycle?.roster?.includes(followerId) || !canEndTurn(next.lifecycle, followerId)) continue;
    const follower = getCombatant(combat, followerId);
    if (!follower) continue;
    const processed = await processIndividualEndTurn(combat, next, followerId, { userId: requestUser.id });
    if (processed.ok) next = processed.state;
    else notify("warn", localize("NDI.Lifecycle.EndReviewNeeded", { name: combatantName(follower) }));
  }
  return next;
}

async function endTurn(combat, state, payload, requestUser) {
  const combatantId = payload.combatantId ?? state.activeCombatantId;
  const combatant = getCombatant(combat, combatantId);
  if (!combatant) throw new Error(localize("NDI.Error.NoActiveCombatant"));
  if (!requestUser.isGM && !userCanOwnCombatant(requestUser, combatant)) {
    throw new Error(localize("NDI.Error.NotOwner"));
  }

  // Lifecycle phases: End Turn claims the individual end boundary and invokes PF2e once.
  if (isLifecyclePhase(state.phase) && state.lifecycle) {
    let liveState = getState(combat) ?? state;
    liveState = refreshCombatantTiming(combat, liveState, combatant.id);

    const turn = liveState.lifecycle?.turns?.[combatant.id];
    if (turn?.endStatus === BOUNDARY_STATUS.COMPLETED || turn?.endStatus === BOUNDARY_STATUS.SKIPPED) {
      if (isTurnEnded(liveState, combatant.id)) {
        lifecycleDiag("end-turn-complete", combat, liveState, {
          combatantId: shortId(combatant.id),
          reason: "already-ended",
        });
        return;
      }
    }

    if (!canEndTurn(liveState.lifecycle, combatant.id) && isTurnEnded(liveState, combatant.id)) {
      lifecycleDiag("end-turn-complete", combat, liveState, {
        combatantId: shortId(combatant.id),
        reason: "already-ended",
      });
      return;
    }
    if (!canEndTurn(liveState.lifecycle, combatant.id)) {
      throw new Error(localize("NDI.Lifecycle.CannotEndTurn"));
    }

    const enforce = isTimingEnforced();
    const eligibility = evaluateEndTurnEligibility(liveState.lifecycle, combatant.id, { enforce });
    if (!eligibility.allowed) {
      lifecycleDiag("priority-end-turn-rejected", combat, liveState, {
        combatantId: shortId(combatant.id),
        reason: eligibility.reason,
      });
      if (liveState.lifecycle?.timing) {
        liveState = structuredClone(liveState);
        liveState.lifecycle.timing = pushTimingAudit(
          liveState.lifecycle.timing,
          eligibility.reason === "waiting-for-confused"
            ? "nonpriority-end-turn-rejected"
            : "priority-end-turn-rejected",
          {
            combatantId: shortId(combatant.id),
            phase: liveState.lifecycle.phase,
            phaseInstanceId: shortId(liveState.lifecycle.phaseInstanceId),
            reason: eligibility.reason,
            userId: shortId(requestUser.id),
          },
        );
        await persistState(combat, liveState, "end-turn-rejected");
      }
      throw new Error(endTurnRejectMessage(eligibility.reason));
    }

    lifecycleDiag("end-turn-requested", combat, liveState, {
      combatantId: shortId(combatant.id),
      userId: shortId(requestUser.id),
    });

    const processed = await processIndividualEndTurn(
      combat,
      withHistory(liveState, `End turn ${combatant.id}`),
      combatant.id,
      { userId: requestUser.id },
    );
    let next = processed.state;
    if (!processed.ok) {
      notify("warn", localize("NDI.Lifecycle.EndReviewNeeded", { name: combatantName(combatant) }));
      return;
    }
    next = await endFollowerTurns(combat, next, combatant.id, requestUser);

    if (eligibility.overrideType === TIMING_OVERRIDE.RESUME_CURRENT_ONCE) {
      const consumed = consumeTimingOverride(
        next.lifecycle.timing,
        combatant.id,
        TIMING_OVERRIDE.RESUME_CURRENT_ONCE,
      );
      next.lifecycle.timing = consumed.timing;
      next.lifecycle.timing = pushTimingAudit(next.lifecycle.timing, "current-actor-resume-granted", {
        combatantId: shortId(combatant.id),
        reason: "consumed",
        phaseInstanceId: shortId(next.lifecycle.phaseInstanceId),
      });
      await persistState(combat, next, "end-turn-override-consumed");
    }

    await clearNativeTurn(combat);
    lifecycleDiag("end-turn-complete", combat, next, {
      combatantId: shortId(combatant.id),
    });

    if (next.lifecycle?.status === LIFECYCLE_STATUS.COMPLETE) {
      lifecycleDiag("phase-complete", combat, next);
      await maybeAutoAdvance(combat, next);
    }
    return;
  }

  // Initiative / legacy fallback: mark acted only.
  let next = markActed(state, combatant.id, true);
  next = finishActivationObservation(next, combatant.id);
  await persistState(combat, next, "end-turn");
  await clearNativeTurn(combat);
}

async function reopenCombatantTurn(combat, state, payload, requestUser) {
  const combatant = getCombatant(combat, payload.combatantId);
  if (!combatant) throw new Error(localize("NDI.Error.InvalidCombatant"));
  if (!requestUser.isGM && !userCanOwnCombatant(requestUser, combatant)) {
    throw new Error(localize("NDI.Error.NotOwner"));
  }

  let liveState = refreshCombatantTiming(combat, getState(combat) ?? state, combatant.id);
  const lifecycleStatus = getCombatantLifecycleStatus(liveState.lifecycle, combatant.id);
  if (!requestUser.isGM && (lifecycleStatus.turnComplete || lifecycleStatus.turnSkipped)) {
    throw new Error(localize("NDI.Error.GmOnly"));
  }
  if (!canReopenTurn(liveState.lifecycle, combatant.id)) {
    throw new Error(localize("NDI.Lifecycle.CannotReopen"));
  }

  const enforce = isTimingEnforced();
  const eligibility = evaluateReopenEligibility(liveState.lifecycle, combatant.id, {
    isGM: requestUser.isGM,
    enforce,
  });
  if (!eligibility.allowed) {
    if (liveState.lifecycle?.timing) {
      liveState = structuredClone(liveState);
      liveState.lifecycle.timing = pushTimingAudit(
        liveState.lifecycle.timing,
        "confused-reopen-rejected",
        {
          combatantId: shortId(combatant.id),
          phaseInstanceId: shortId(liveState.lifecycle.phaseInstanceId),
          userId: shortId(requestUser.id),
        },
      );
      await persistState(combat, liveState, "reopen-rejected");
    }
    throw new Error(localize("NDI.Timing.ConfusedReopenRejected"));
  }

  // GM reopening a Confused turn requires the dedicated override path (or confirmation flag).
  if (eligibility.requiresOverride && requestUser.isGM && !payload.timingOverrideConfirmed) {
    throw new Error(localize("NDI.Timing.UseReopenConfusedControl"));
  }

  const result = reopenTurn(withHistory(liveState, `Reopen turn ${combatant.id}`), combatant.id);
  if (!result.changed) return;
  let next = applyReopenTiming(result.state, combatant.id);
  if (eligibility.requiresOverride) {
    next.lifecycle.timing = pushTimingAudit(next.lifecycle.timing, "confused-reopen-overridden", {
      combatantId: shortId(combatant.id),
      phaseInstanceId: shortId(next.lifecycle.phaseInstanceId),
      userId: shortId(requestUser.id),
    });
  }
  await persistState(combat, next, "reopen-turn");
  lifecycleDiag("turn-reopened", combat, next, {
    combatantId: shortId(combatant.id),
  });
}

async function endRemainingTurns(combat, state, requestUser) {
  if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
  if (!isLifecyclePhase(state.phase) || !state.lifecycle) {
    throw new Error(localize("NDI.Lifecycle.NotOpen"));
  }
  if (![LIFECYCLE_STATUS.OPEN, LIFECYCLE_STATUS.COMPLETE].includes(state.lifecycle.status)) {
    throw new Error(localize("NDI.Lifecycle.NotOpen"));
  }

  // Process and End Remaining: native end for each incomplete combatant.
  let next = withHistory(state, "Process and end remaining turns");
  const roster = [...(next.lifecycle?.roster ?? [])];
  for (const combatantId of roster) {
    const turn = next.lifecycle?.turns?.[combatantId];
    if (!turn) continue;
    if (turn.endStatus === BOUNDARY_STATUS.COMPLETED || turn.endStatus === BOUNDARY_STATUS.SKIPPED) {
      continue;
    }
    const processed = await processIndividualEndTurn(combat, next, combatantId, {
      userId: requestUser.id,
    });
    next = processed.state;
    if (!processed.ok) {
      notify("error", localize("NDI.Lifecycle.ProcessRemainingFailed"));
      return;
    }
  }
  lifecycleDiag("phase-complete", combat, next, { processedRemaining: true });
  await maybeAutoAdvance(combat, next);
}

async function forceAdvance(combat, state, requestUser) {
  if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
  const target = nextPhaseValue(state.phase);
  await transitionAndAutoAdvance(combat, state, target, { force: true });
}

async function processEndRemainingAndAdvance(combat, state, requestUser) {
  if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
  const target = nextPhaseValue(state.phase);
  await transitionAndAutoAdvance(combat, state, target, { processRemaining: true });
}

async function acknowledgeLifecycleMigration(combat, state, requestUser) {
  if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
  if (!state.lifecycleMigrationNotice) return;
  const next = withHistory(state, "Acknowledge lifecycle migration");
  next.lifecycleMigrationNotice = false;
  await persistState(combat, next, "ack-lifecycle-migration");
}

function nextPhaseValue(phase) {
  const order = [PHASES.INITIATIVE, PHASES.VANGUARD, PHASES.ENEMY, PHASES.REARGUARD, PHASES.HAZARD];
  const index = order.indexOf(phase);
  return order[(index + 1) % order.length];
}

/** Does anything in this combat act in the Hazard phase this round? */
export function combatHasHazards(combat, state) {
  return rosterDescriptors(combat, state).some((descriptor) => descriptor.phase === PHASES.HAZARD);
}

function autoAdvanceMode() {
  try {
    return game.settings.get(MODULE_ID, SETTINGS.AUTO_ADVANCE_PHASES) === true
      ? AUTO_ADVANCE.AUTOMATIC
      : AUTO_ADVANCE.OFF;
  } catch (_error) {
    return AUTO_ADVANCE.OFF;
  }
}

/**
 * A lifecycle phase may auto-advance when every roster turn is resolved
 * (status Complete) or when it is open with nobody left to act — including
 * a phase that opened with an empty roster.
 */
export function phaseReadyForAutoAdvance(lifecycle, combatantIds = null) {
  if (!lifecycle) return false;
  if (lifecycle.status === LIFECYCLE_STATUS.COMPLETE) return true;
  if (lifecycle.status !== LIFECYCLE_STATUS.OPEN) return false;
  return phaseAdvanceReady(lifecycle, { combatantIds });
}

const MAX_CHAINED_AUTO_ADVANCES = 4;

async function maybeAutoAdvance(combat, state, depth = 0) {
  if (!isPrimaryGM()) return;
  if (!isLifecyclePhase(state?.phase)) return;
  if (!phaseReadyForAutoAdvance(state.lifecycle, combatantIdList(combat))) return;

  const mode = autoAdvanceMode();
  if (mode === AUTO_ADVANCE.OFF) return;

  const key = `${combat.id}:${state.lifecycle.phaseInstanceId}`;
  if (mode === AUTO_ADVANCE.PROMPT) {
    if (autoAdvancePrompted.has(key)) return;
    autoAdvancePrompted.add(key);
    const DialogV2 = foundry?.applications?.api?.DialogV2;
    const label = state.phase;
    let confirmed = false;
    if (DialogV2?.confirm) {
      confirmed = await DialogV2.confirm({
        window: { title: localize("NDI.Lifecycle.AdvancePhase") },
        content: `<p>${localize("NDI.Lifecycle.PhaseCompletePrompt", { phase: label })}</p>`,
        yes: { default: true },
      });
    } else {
      confirmed = window.confirm(localize("NDI.Lifecycle.PhaseCompletePrompt", { phase: label }));
    }
    if (!confirmed) return;
    const live = getState(combat);
    if (!live?.enabled || live.lifecycle?.phaseInstanceId !== state.lifecycle.phaseInstanceId) return;
    await transitionToPhase(combat, live, nextPhaseValue(live.phase), { force: false });
    return;
  }

  if (mode === AUTO_ADVANCE.AUTOMATIC) {
    // Queued mutation — not a timing heuristic.
    const live = getState(combat);
    if (!live?.enabled || live.lifecycle?.phaseInstanceId !== state.lifecycle.phaseInstanceId) return;
    if (!phaseReadyForAutoAdvance(live.lifecycle, combatantIdList(combat))) return;
    if (phaseTransitionLocks.has(combat.id)) return;
    await transitionToPhase(combat, live, nextPhaseValue(live.phase), { force: false });
    // The phase just entered may have nobody in it; keep going (bounded).
    if (depth < MAX_CHAINED_AUTO_ADVANCES) await maybeAutoAdvance(combat, getState(combat), depth + 1);
  }
}

/** After any manual transition, skip straight past an empty phase when auto-advance is on. */
async function transitionAndAutoAdvance(combat, state, targetPhase, options = {}) {
  const next = await transitionToPhase(combat, state, targetPhase, options);
  await maybeAutoAdvance(combat, getState(combat) ?? next);
  return next;
}

async function retryFailedStart(combat, state) {
  if (!state.lifecycle || state.lifecycle.status !== LIFECYCLE_STATUS.ERROR) {
    if (state.lifecycle?.status !== LIFECYCLE_STATUS.INTERRUPTED) {
      throw new Error(localize("NDI.Lifecycle.NoFailedStart"));
    }
  }
  lifecycleDiag("lifecycle-recovery-requested", combat, state, { action: "retry-start" });
  const retryable = retryableStartCandidates(state.lifecycle);
  if (!retryable.length) throw new Error(localize("NDI.Lifecycle.RetryUnsafe"));
  // Reset overall status so start can resume; keep completed combatants.
  let next = structuredClone(state);
  next.lifecycle.status = LIFECYCLE_STATUS.STARTING;
  next.lifecycle.start.status = BOUNDARY_STATUS.PROCESSING;
  next.lifecycle.start.failedCombatants = [];
  await persistState(combat, next, "retry-failed-start");
  next = await runStartBoundary(combat, next, {
    onlyFailedOrInterrupted: true,
    onlyCombatantIds: retryable,
  });
  return next;
}

async function skipFailedStartHandler(combat, state) {
  const failedIds = startCandidates(state.lifecycle, { onlyFailedOrInterrupted: true });
  let next = skipFailedStarts(withHistory(state, "Skip failed starts"));
  next = reviewAdministrativeSourceLinks(
    next,
    failedIds,
    "failed-start-skipped",
    [SOURCE_LINK_BOUNDARY.SOURCE_START, SOURCE_LINK_BOUNDARY.TARGET_START],
  );
  // If all starts resolved, open the phase.
  const pending = startCandidates(next.lifecycle);
  if (pending.length === 0) {
    next = completeStartBoundary(next, { error: false });
  } else {
    next.lifecycle.status = LIFECYCLE_STATUS.ERROR;
  }
  await persistState(combat, next, "skip-failed-start");
  lifecycleDiag("lifecycle-recovery-requested", combat, next, { action: "skip-start" });
  return next;
}

async function retryFailedEnd(combat, state) {
  if (
    !state.lifecycle ||
    ![LIFECYCLE_STATUS.ERROR, LIFECYCLE_STATUS.INTERRUPTED, LIFECYCLE_STATUS.ENDING].includes(
      state.lifecycle.status,
    )
  ) {
    throw new Error(localize("NDI.Lifecycle.NoFailedEnd"));
  }
  lifecycleDiag("lifecycle-recovery-requested", combat, state, { action: "retry-end" });
  const retryable = retryableEndCandidates(state.lifecycle);
  if (!retryable.length) throw new Error(localize("NDI.Lifecycle.RetryUnsafe"));
  let next = structuredClone(state);
  next.lifecycle.status = LIFECYCLE_STATUS.ENDING;
  next.lifecycle.end.status = BOUNDARY_STATUS.PROCESSING;
  next.lifecycle.end.failedCombatants = [];
  await persistState(combat, next, "retry-failed-end");
  const endResult = await runEndBoundary(combat, next, {
    onlyFailedOrInterrupted: true,
    onlyCombatantIds: retryable,
  });
  if (!endResult.ok) return endResult.state;

  // After successful end recovery, enter the next phase.
  return transitionToPhase(combat, endResult.state, nextPhaseValue(endResult.state.phase), {
    force: false,
  });
}

async function skipFailedEndHandler(combat, state) {
  const failedIds = endCandidates(state.lifecycle, { onlyFailedOrInterrupted: true });
  let next = skipFailedEnds(withHistory(state, "Skip failed ends"));
  next = reviewAdministrativeSourceLinks(
    next,
    failedIds,
    "failed-end-skipped",
    [SOURCE_LINK_BOUNDARY.SOURCE_END, SOURCE_LINK_BOUNDARY.TARGET_END],
  );
  for (const combatantId of failedIds) {
    next = finishActivationObservation(next, combatantId);
  }
  const pending = endCandidates(next.lifecycle);
  if (pending.length === 0) {
    next = completeEndBoundary(next, { error: false });
    await persistState(combat, next, "skip-failed-end");
    lifecycleDiag("lifecycle-recovery-requested", combat, next, { action: "skip-end" });
    return transitionToPhase(combat, next, nextPhaseValue(next.phase), { force: false });
  }
  next.lifecycle.status = LIFECYCLE_STATUS.ERROR;
  await persistState(combat, next, "skip-failed-end");
  return next;
}

async function delayCombatant(combat, state, payload, requestUser) {
  if (state.phase !== PHASES.VANGUARD) throw new Error(localize("NDI.Error.DelayOnlyVanguard"));
  const combatant = getCombatant(combat, payload.combatantId ?? state.activeCombatantId);
  if (!combatant || combatantSide(combatant) !== "party") throw new Error(localize("NDI.Error.InvalidVanguard"));
  if (!requestUser.isGM && !userCanOwnCombatant(requestUser, combatant)) {
    throw new Error(localize("NDI.Error.NotOwner"));
  }

  const isGmMove = payload.type === REQUESTS.MOVE_REARGUARD || payload.gmMove === true;
  if (isGmMove && !requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));

  // Re-read combat / lifecycle / live conditions before voluntary Delay.
  let liveState = refreshCombatantTiming(combat, getState(combat) ?? state, combatant.id);
  const enforce = isTimingEnforced();

  if (!isGmMove) {
    const eligibility = evaluateDelayEligibility(liveState.lifecycle, combatant.id, { enforce });
    if (!eligibility.allowed) {
      if (liveState.lifecycle?.timing) {
        liveState = structuredClone(liveState);
        const event =
          eligibility.blockReason === "confused"
            ? "delay-blocked-confused"
            : eligibility.blockReason === "restrained"
              ? "delay-blocked-restrained"
              : "delay-blocked-grabbed";
        liveState.lifecycle.timing = pushTimingAudit(liveState.lifecycle.timing, event, {
          combatantId: shortId(combatant.id),
          phase: liveState.lifecycle.phase,
          phaseInstanceId: shortId(liveState.lifecycle.phaseInstanceId),
          restriction: eligibility.blockReason,
          userId: shortId(requestUser.id),
        });
        await persistState(combat, liveState, "delay-blocked");
      }
      throw new Error(delayBlockMessage(eligibility.blockReason));
    }

    // Consume Allow Delay Once after validation, before mutation.
    if (eligibility.overrideType === TIMING_OVERRIDE.ALLOW_DELAY_ONCE) {
      const consumed = consumeTimingOverride(
        liveState.lifecycle.timing,
        combatant.id,
        TIMING_OVERRIDE.ALLOW_DELAY_ONCE,
      );
      if (!consumed.consumed) {
        throw new Error(delayBlockMessage(eligibility.blockReason));
      }
      liveState = structuredClone(liveState);
      liveState.lifecycle.timing = pushTimingAudit(consumed.timing, "delay-override-consumed", {
        combatantId: shortId(combatant.id),
        overrideType: TIMING_OVERRIDE.ALLOW_DELAY_ONCE,
        phaseInstanceId: shortId(liveState.lifecycle.phaseInstanceId),
      });
    }
  } else if (liveState.lifecycle?.timing) {
    liveState = structuredClone(liveState);
    liveState.lifecycle.timing = grantTimingOverride(
      liveState.lifecycle.timing,
      combatant.id,
      TIMING_OVERRIDE.MOVE_REARGUARD,
      { grantedBy: requestUser.id },
    );
    const consumed = consumeTimingOverride(
      liveState.lifecycle.timing,
      combatant.id,
      TIMING_OVERRIDE.MOVE_REARGUARD,
    );
    liveState.lifecycle.timing = pushTimingAudit(consumed.timing, "delay-override-consumed", {
      combatantId: shortId(combatant.id),
      overrideType: TIMING_OVERRIDE.MOVE_REARGUARD,
      phaseInstanceId: shortId(liveState.lifecycle.phaseInstanceId),
    });
  }

  // Delay transfers the same open turn to Rearguard. It deliberately does not
  // claim End, mark acted, or emit/native-process any end-turn boundary.
  // A turn nobody has claimed yet may be delayed too, like End Turn. If someone else
  // is acting meanwhile, they stay the active one.
  const actingId = liveState.activeCombatantId;
  const stillActing = actingId && String(actingId) !== String(combatant.id) ? actingId : null;
  const delayed = delayActiveTurnToRearguard(
    { ...withHistory(liveState, `Delay ${combatant.id} to rearguard`), activeCombatantId: String(combatant.id) },
    combatant.id,
    {
      userId: requestUser.id,
      expectedRound: payload.expectedRound,
      expectedPhaseInstanceId: payload.expectedPhaseInstanceId,
    },
  );
  if (!delayed.changed) {
    if (delayed.review) await persistState(combat, delayed.state, "delay-review");
    lifecycleDiag("delay-rejected", combat, delayed.state, {
      combatantId: shortId(combatant.id),
      reason: delayed.reason,
    });
    throw new Error(localize("NDI.Error.DelayUnavailable"));
  }
  let next = delayed.state;
  if (next.lifecycle?.timing) {
    next.lifecycle.timing = pushTimingAudit(next.lifecycle.timing, "delay-allowed", {
      combatantId: shortId(combatant.id),
      phaseInstanceId: shortId(next.lifecycle.phaseInstanceId),
      reason: isGmMove ? "gm-move" : "voluntary",
    });
  }
  // Remove the transferred actor from the Vanguard priority gate. The turn
  // itself remains pending in the delayed snapshot until Rearguard resolves it.
  if (next.lifecycle?.timing) {
    next.lifecycle.timing = markPriorityResolved(next.lifecycle.timing, combatant.id);
    next.lifecycle.timing = recomputePriorityGate(next.lifecycle.timing, next.lifecycle);
  }
  // Delay pauses observation only. It does not claim or invoke End Turn; the
  // Rearguard claim starts a new activation session for the same actual turn.
  next = finishActivationObservation(next, combatant.id);
  // Companions delay with their master.
  for (const followerId of followersOf(next, combatant.id)) {
    if (!next.lifecycle?.roster?.includes(followerId)) continue;
    const moved = delayActiveTurnToRearguard({ ...next, activeCombatantId: followerId }, followerId, {
      userId: requestUser.id,
    });
    if (!moved.changed) continue;
    next = moved.state;
    if (next.lifecycle?.timing) {
      next.lifecycle.timing = markPriorityResolved(next.lifecycle.timing, followerId);
      next.lifecycle.timing = recomputePriorityGate(next.lifecycle.timing, next.lifecycle);
    }
  }
  next.activeCombatantId = stillActing && next.lifecycle?.roster?.includes(stillActing) ? stillActing : null;
  await persistState(combat, next, "delay-rearguard");
  if (!next.activeCombatantId) await clearNativeTurn(combat);
  if (next.lifecycle?.status === LIFECYCLE_STATUS.COMPLETE) {
    await maybeAutoAdvance(combat, next);
  }
}

async function markCombatantActed(combat, state, payload, requestUser) {
  const combatant = getCombatant(combat, payload.combatantId);
  if (!combatant) throw new Error(localize("NDI.Error.InvalidCombatant"));
  if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));

  if (isLifecyclePhase(state.phase) && state.lifecycle?.roster?.includes(combatant.id)) {
    if (payload.acted === false) {
      const result = reopenTurn(withHistory(state, `Restore turn ${combatant.id}`), combatant.id);
      await persistState(combat, result.state, "mark-acted");
    } else if (payload.skipWithoutProcessing) {
      const result = markTurnSkipped(
        withHistory(state, `Mark skipped ${combatant.id}`),
        combatant.id,
        { userId: requestUser.id, reason: "marked-skipped" },
      );
      result.state = finishActivationObservation(result.state, combatant.id);
      await persistState(combat, result.state, "mark-skipped");
      if (result.state.lifecycle?.status === LIFECYCLE_STATUS.COMPLETE) {
        await maybeAutoAdvance(combat, result.state);
      }
    } else {
      // Authoritative End Turn pipeline (native once) — same as portrait End Turn.
      await endTurn(combat, state, { combatantId: combatant.id }, requestUser);
      return;
    }
    if ((getState(combat)?.activeCombatantId ?? null) == null) await clearNativeTurn(combat);
    return;
  }

  let next = markActed(state, combatant.id, payload.acted !== false);
  if (payload.acted !== false) next = finishActivationObservation(next, combatant.id);
  await persistState(combat, next, "mark-acted");
  if (next.activeCombatantId == null) await clearNativeTurn(combat);
}

async function undo(combat, state) {
  diag("undo-requested", {
    combatId: shortId(combat.id),
    phase: state.phase,
    revision: Number(state.revision ?? 0),
    combatants: combatantIdList(combat).length,
  });

  const undone = undoState(state);
  if (!undone) {
    notify("info", localize("NDI.Notify.NothingToUndo"));
    return;
  }

  if (undoCrossesPhaseEnd(state) || state.lifecycle?.end?.status === BOUNDARY_STATUS.COMPLETED || undoCrossesPlacementStart(state)) {
    const DialogV2 = foundry?.applications?.api?.DialogV2;
    const placementStart = undoCrossesPlacementStart(state);
    const title = placementStart
      ? localize("NDI.Placement.UndoStateOnly")
      : localize("NDI.Undo.PhaseStateOnly");
    const warning = placementStart
      ? localize("NDI.Placement.UndoNativeWarning")
      : localize("NDI.Undo.PhaseEndWarning");
    const content = `<p><strong>${title}</strong></p><p>${warning}</p>`;
    let confirmed = false;
    if (DialogV2?.confirm) {
      confirmed = await DialogV2.confirm({
        window: { title },
        content,
        yes: { default: false },
      });
    } else {
      confirmed = window.confirm(warning);
    }
    if (!confirmed) return;
  }

  const restored = normalizeUndoRestore(undone.state, combatantIdList(combat));
  // Do not replay native start/end from undo — state only.
  let toPersist = restored;
  if (undoCrossesPlacementStart(state)) {
    toPersist = pushPlacementAudit(restored, "placement-undo-state-only", {
      combatId: shortId(combat.id),
      revision: String(state.revision ?? 0),
    });
  }
  // Gameplay undo is state-only and must not erase observational history.
  // Keep running timers for combatants that still exist after the restore.
  const reconciledTiming = reconcileActivationTiming(state.activationTiming, {
    liveCombatantIds: combatantIdList(combat),
    trackingEnabled: isActivationTrackingEnabled(),
  });
  toPersist.activationTiming = reconciledTiming.timing;
  const saved = await persistState(combat, toPersist, "undo");
  await mustUpdateCombat(combat, { round: restored.round, turn: null });
  if (restored.activeCombatantId) await setNativeTurn(combat, restored.activeCombatantId);

  diag("undo-complete", {
    combatId: shortId(combat.id),
    phase: restored.phase,
    revision: saved.revision,
    combatants: combatantIdList(combat).length,
  });
  notify("info", localize("NDI.Notify.Undid", { label: readableHistoryLabel(combat, undone.label) }));
}

/**
 * History labels are stored with combatant ids (they must stay stable for
 * undo bookkeeping); show names instead when a label reaches the screen.
 */
export function readableHistoryLabel(combat, label) {
  return String(label ?? "").replace(/\b[A-Za-z0-9]{16}\b/g, (token) => {
    const combatant = getCombatant(combat, token);
    return combatant ? combatantName(combatant) : token;
  });
}

async function endDynamicCombat(combat, state) {
  let timingState = getState(combat) ?? state;
  try {
    const finalized = finishAllActivationObservations(timingState);
    timingState = refreshActivationSummaryLabels(finalized.state, combat);
    const phasesStopped = stopAllPhaseTiming(timingState.activationTiming?.phases ?? []);
    timingState.activationTiming = { ...timingState.activationTiming, phases: phasesStopped.records };
    const phaseMode = activationTimingMode() === TIMING_MODES.PHASE;
    const shouldPostTiming =
      isActivationTrackingEnabled() && !timingState.activationTiming?.summaryPosted;

    if (shouldPostTiming) {
      const marked = markActivationSummaryPosted(timingState.activationTiming);
      timingState.activationTiming = marked.timing;
      // Persist the exactly-once claim before public emission so multiple GM
      // clients or a repeated End request cannot duplicate the timing card.
      await persistState(combat, timingState, "combat-timing-summary-claimed", { phaseTiming: false });
      try {
        await publicChat(
          phaseMode
            ? phaseTimingSummaryHTML(timingState.activationTiming.phases)
            : activationTimingSummaryHTML(timingState.activationTiming),
        );
      } catch (error) {
        console.error(`${MODULE_ID} | combat timing summary failed`, {
          combatId: shortId(combat.id),
          reason: error?.message ?? "summary-failed",
        });
      }
    } else if (finalized.changed || phasesStopped.changed) {
      await persistState(combat, timingState, "combat-timing-finalized", { phaseTiming: false });
    }
  } catch (error) {
    console.error(`${MODULE_ID} | combat end timing cleanup failed`, {
      combatId: shortId(combat.id),
      reason: error?.message ?? "timing-cleanup-failed",
    });
    timingState = getState(combat) ?? timingState;
  }

  try {
    await releaseSourceLinkedEffects(combat, timingState);
  } catch (error) {
    console.error(`${MODULE_ID} | combat end source-link release failed`, {
      combatId: shortId(combat.id),
      reason: error?.message ?? "source-link-release-failed",
    });
  }

  let cleaned = timingState;
  try {
    cleaned = await clearManagedRaisedShields(combat, timingState);
  } catch (error) {
    console.error(`${MODULE_ID} | combat end shield cleanup failed`, {
      combatId: shortId(combat.id),
      reason: error?.message ?? "shield-cleanup-failed",
    });
  }

  const next = foundry.utils.deepClone(cleaned ?? timingState);
  next.enabled = false;
  next.lifecycle = null;
  try {
    await persistState(combat, next, "combat-end-cleanup");
  } catch (error) {
    console.error(`${MODULE_ID} | combat end cleanup failed`, {
      combatId: shortId(combat.id),
      reason: error?.message ?? "cleanup-failed",
    });
  }
  diag("combat-ended-cleanup", {
    combatId: shortId(combat.id),
    revision: Number(next.revision ?? 0),
  });

  try {
    await combat.delete();
  } catch (error) {
    console.error(`${MODULE_ID} | combat delete failed after end cleanup`, {
      combatId: shortId(combat.id),
      reason: error?.message ?? "delete-failed",
    });
    throw error;
  }
}

/* -------------------------------------------- */
/*  GM timing overrides                         */
/* -------------------------------------------- */

async function requireOpenLifecycle(combat, state) {
  const live = structuredClone(getState(combat) ?? state);
  if (!live?.lifecycle || live.lifecycle.status !== LIFECYCLE_STATUS.OPEN) {
    throw new Error(localize("NDI.Lifecycle.NotOpen"));
  }
  live.lifecycle.timing = ensureTiming(live.lifecycle);
  return live;
}

async function timingAllowDelayOnce(combat, state, payload, requestUser) {
  if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
  const combatant = getCombatant(combat, payload.combatantId);
  if (!combatant) throw new Error(localize("NDI.Error.InvalidCombatant"));
  let live = await requireOpenLifecycle(combat, state);
  live = refreshCombatantTiming(combat, live, combatant.id);
  const record = live.lifecycle.timing.combatants?.[combatant.id];
  const needsConfirm =
    record?.delayBlockReason === "restrained" || record?.delayBlockReason === "confused";
  if (needsConfirm && !payload.confirmed) {
    throw new Error(localize("NDI.Timing.OverrideNeedsConfirm"));
  }
  live = structuredClone(live);
  live.lifecycle.timing = grantTimingOverride(
    live.lifecycle.timing,
    combatant.id,
    TIMING_OVERRIDE.ALLOW_DELAY_ONCE,
    { grantedBy: requestUser.id },
  );
  live.lifecycle.timing = pushTimingAudit(live.lifecycle.timing, "delay-override-granted", {
    combatantId: shortId(combatant.id),
    overrideType: TIMING_OVERRIDE.ALLOW_DELAY_ONCE,
    phaseInstanceId: shortId(live.lifecycle.phaseInstanceId),
    userId: shortId(requestUser.id),
  });
  await persistState(combat, withHistory(live, `Allow delay once ${combatant.id}`), "timing-allow-delay");
  notify("info", localize("NDI.Timing.AllowDelayOnceGranted"));
}

async function timingResolvePriority(combat, state, payload, requestUser) {
  if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
  if (!payload.confirmed) throw new Error(localize("NDI.Timing.OverrideNeedsConfirm"));
  const combatant = getCombatant(combat, payload.combatantId);
  if (!combatant) throw new Error(localize("NDI.Error.InvalidCombatant"));
  let live = await requireOpenLifecycle(combat, state);
  live = structuredClone(live);
  live.lifecycle.timing = markPriorityResolved(live.lifecycle.timing, combatant.id);
  live.lifecycle.timing = recomputePriorityGate(live.lifecycle.timing, live.lifecycle);
  live.lifecycle.timing = pushTimingAudit(live.lifecycle.timing, "confused-priority-resolved", {
    combatantId: shortId(combatant.id),
    reason: "gm-resolve-priority",
    phaseInstanceId: shortId(live.lifecycle.phaseInstanceId),
    userId: shortId(requestUser.id),
  });
  await persistState(combat, withHistory(live, `Resolve priority ${combatant.id}`), "timing-resolve-priority");
}

async function timingSkipPriority(combat, state, payload, requestUser) {
  if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
  if (!payload.confirmed) throw new Error(localize("NDI.Timing.OverrideNeedsConfirm"));
  const combatant = getCombatant(combat, payload.combatantId);
  if (!combatant) throw new Error(localize("NDI.Error.InvalidCombatant"));
  let live = await requireOpenLifecycle(combat, state);
  live = structuredClone(live);
  live.lifecycle.timing = grantTimingOverride(
    live.lifecycle.timing,
    combatant.id,
    TIMING_OVERRIDE.SKIP_PRIORITY,
    { grantedBy: requestUser.id },
  );
  // Leave override unconsumed so the combatant stays exempt from the gate this phase.
  live.lifecycle.timing = recomputePriorityGate(live.lifecycle.timing, live.lifecycle);
  live.lifecycle.timing = pushTimingAudit(live.lifecycle.timing, "confused-priority-advanced", {
    combatantId: shortId(combatant.id),
    reason: "gm-skip-priority",
    phaseInstanceId: shortId(live.lifecycle.phaseInstanceId),
    userId: shortId(requestUser.id),
  });
  await persistState(combat, withHistory(live, `Skip priority ${combatant.id}`), "timing-skip-priority");
}

async function timingReopenConfused(combat, state, payload, requestUser) {
  if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
  if (!payload.confirmed) throw new Error(localize("NDI.Timing.OverrideNeedsConfirm"));
  return reopenCombatantTurn(
    combat,
    state,
    { ...payload, timingOverrideConfirmed: true },
    requestUser,
  );
}

async function timingResumeCurrentOnce(combat, state, payload, requestUser) {
  if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
  const combatant = getCombatant(combat, payload.combatantId);
  if (!combatant) throw new Error(localize("NDI.Error.InvalidCombatant"));
  let live = await requireOpenLifecycle(combat, state);
  live = structuredClone(live);
  live.lifecycle.timing = grantTimingOverride(
    live.lifecycle.timing,
    combatant.id,
    TIMING_OVERRIDE.RESUME_CURRENT_ONCE,
    { grantedBy: requestUser.id },
  );
  live.lifecycle.timing = pushTimingAudit(live.lifecycle.timing, "current-actor-resume-granted", {
    combatantId: shortId(combatant.id),
    phaseInstanceId: shortId(live.lifecycle.phaseInstanceId),
    userId: shortId(requestUser.id),
  });
  await persistState(combat, withHistory(live, `Resume once ${combatant.id}`), "timing-resume-once");
  notify("info", localize("NDI.Timing.ResumeGranted"));
}

async function timingClearOverride(combat, state, payload, requestUser) {
  if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
  const combatant = getCombatant(combat, payload.combatantId);
  if (!combatant) throw new Error(localize("NDI.Error.InvalidCombatant"));
  let live = await requireOpenLifecycle(combat, state);
  live = structuredClone(live);
  live.lifecycle.timing = clearTimingOverride(live.lifecycle.timing, combatant.id);
  live.lifecycle.timing = pushTimingAudit(live.lifecycle.timing, "timing-override-cleared", {
    combatantId: shortId(combatant.id),
    phaseInstanceId: shortId(live.lifecycle.phaseInstanceId),
    userId: shortId(requestUser.id),
  });
  await persistState(combat, withHistory(live, `Clear timing override ${combatant.id}`), "timing-clear-override");
}

async function timingReconcileRequest(combat, state, requestUser) {
  if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
  const live = getState(combat) ?? state;
  const result = reconcileTimingState(combat, live, { reason: "gm-reconcile" });
  if (result.changed) {
    await persistState(combat, result.state, "timing-reconcile");
  }
  if (result.adapterFailures > 0) {
    notify("warn", localize("NDI.Timing.AdapterWarning"));
  }
}

/* -------------------------------------------- */
/*  GM initiative / phase placement editor      */
/* -------------------------------------------- */

/**
 * Process a single combatant's missing start boundary while phase stays Open.
 * Does not flip lifecycle to Starting or create a new phaseInstanceId.
 */
async function runSingleCombatantStart(combat, state, combatantId) {
  let next = structuredClone(state);
  const id = String(combatantId);
  if (!next.lifecycle?.turns?.[id]) return next;

  const liveCombatant = getCombatant(combat, id);
  const roundOfLastTurn = Number(
    liveCombatant?.roundOfLastTurn ?? liveCombatant?.flags?.pf2e?.roundOfLastTurn ?? NaN,
  );
  if (Number.isFinite(roundOfLastTurn) && roundOfLastTurn === Number(next.round ?? combat.round)) {
    next = markCombatantStartResult(next, id, { ok: true });
    next = await expireDefensesForCombatant(combat, next, id);
    emitCombatantTurnReady(combat, next, id);
    next = pushPlacementAudit(next, "placement-start-boundary-preserved", {
      combatantId: shortId(id),
      reason: "already-started-this-round",
      round: String(next.round),
    });
    return next;
  }

  if (hasStartBoundaryThisRound(next.lifecycle, id)) {
    next = pushPlacementAudit(next, "placement-start-boundary-preserved", {
      combatantId: shortId(id),
      reason: "start-already-recorded",
      round: String(next.round),
    });
    return next;
  }

  next = markCombatantStartProcessing(next, id);
  await persistState(combat, next, "placement-start-processing");
  emitCombatantTurnStarted(combat, next, id);
  next = pushPlacementAudit(next, "placement-start-boundary-invoked", {
    combatantId: shortId(id),
    round: String(next.round),
    phaseInstanceId: shortId(next.lifecycle.phaseInstanceId),
  });

  const result = await processStartTurn(combat, id);
  if (result.ok) {
    next = await processSourceLinkedBoundarySafely(combat, next, id, "start");
    next = markCombatantStartResult(next, id, { ok: true });
    next = await expireDefensesForCombatant(combat, next, id);
    emitCombatantTurnReady(combat, next, id);
  } else {
    if (result.nativeMethod) {
      next = reviewAdministrativeSourceLinks(
        next,
        [id],
        "native-start-ambiguous",
        [SOURCE_LINK_BOUNDARY.SOURCE_START, SOURCE_LINK_BOUNDARY.TARGET_START],
      );
    }
    next = markCombatantStartResult(next, id, {
      ok: false,
      reason: adapterReasonMessage(result),
    });
    next.lifecycle.status = LIFECYCLE_STATUS.ERROR;
    emitLifecycleReview(combat, next, id, "start");
    notify("error", localize("NDI.Lifecycle.StartFailed"));
  }
  return next;
}

async function processCombatantStartNow(combat, state, payload, requestUser, { retry = false } = {}) {
  if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
  const combatant = getCombatant(combat, payload.combatantId);
  if (!combatant) throw new Error(localize("NDI.Error.InvalidCombatant"));
  const live = getState(combat) ?? state;
  const turn = live.lifecycle?.turns?.[combatant.id];
  if (!live.lifecycle?.roster?.includes(combatant.id) || !turn) {
    throw new Error(localize("NDI.Lifecycle.NotInRoster"));
  }
  if (retry) {
    if (!canRetryStartBoundary(live.lifecycle, combatant.id)) {
      throw new Error(localize("NDI.Lifecycle.RetryUnsafe"));
    }
  } else if (turn.startStatus !== BOUNDARY_STATUS.PENDING) {
    throw new Error(localize("NDI.Lifecycle.StartAlreadyClaimed"));
  }
  if (![LIFECYCLE_STATUS.OPEN, LIFECYCLE_STATUS.COMPLETE, LIFECYCLE_STATUS.ERROR].includes(live.lifecycle.status)) {
    throw new Error(localize("NDI.Lifecycle.NotOpen"));
  }
  let next = withHistory(live, `${retry ? "Retry" : "Process"} start turn ${combatant.id}`);
  if (next.lifecycle.status === LIFECYCLE_STATUS.COMPLETE || next.lifecycle.status === LIFECYCLE_STATUS.ERROR) {
    next.lifecycle.status = LIFECYCLE_STATUS.OPEN;
  }
  next = await runSingleCombatantStart(combat, next, combatant.id);
  await persistState(combat, next, retry ? "retry-combatant-start" : "process-combatant-start");
  return next;
}

async function retryCombatantEnd(combat, state, payload, requestUser) {
  if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
  const combatant = getCombatant(combat, payload.combatantId);
  if (!combatant) throw new Error(localize("NDI.Error.InvalidCombatant"));
  const live = getState(combat) ?? state;
  if (!canRetryEndBoundary(live.lifecycle, combatant.id)) {
    throw new Error(localize("NDI.Lifecycle.RetryUnsafe"));
  }
  let next = withHistory(live, `Retry end turn ${combatant.id}`);
  next.lifecycle.status = LIFECYCLE_STATUS.OPEN;
  const result = await processIndividualEndTurn(combat, next, combatant.id, { userId: requestUser.id });
  if (!result.ok) return result.state;
  await clearNativeTurn(combat);
  if (result.state.lifecycle?.status === LIFECYCLE_STATUS.COMPLETE) {
    await maybeAutoAdvance(combat, result.state);
  }
  return result.state;
}

async function markCombatantComplete(combat, state, payload, requestUser) {
  if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
  const combatant = getCombatant(combat, payload.combatantId);
  if (!combatant) throw new Error(localize("NDI.Error.InvalidCombatant"));
  const result = markTurnCompleteAdministrative(
    withHistory(getState(combat) ?? state, `Mark complete ${combatant.id}`),
    combatant.id,
    { userId: requestUser.id },
  );
  if (!result.changed) throw new Error(localize("NDI.Lifecycle.AdministrativeRejected"));
  result.state.sourceLinkedTiming = reviewSourceLinkedAdministrativeBoundary(
    result.state.sourceLinkedTiming,
    {
      combatantId: combatant.id,
      round: result.state.round,
      boundaries: [SOURCE_LINK_BOUNDARY.SOURCE_END, SOURCE_LINK_BOUNDARY.TARGET_END],
      reason: "administrative-complete",
    },
  );
  result.state = finishActivationObservation(result.state, combatant.id);
  await persistState(combat, result.state, "mark-turn-complete");
  await clearNativeTurn(combat);
  if (result.state.lifecycle?.status === LIFECYCLE_STATUS.COMPLETE) {
    await maybeAutoAdvance(combat, result.state);
  }
  return result.state;
}

async function markCombatantSkipped(combat, state, payload, requestUser) {
  if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
  const combatant = getCombatant(combat, payload.combatantId);
  if (!combatant) throw new Error(localize("NDI.Error.InvalidCombatant"));
  const result = markTurnSkipped(
    withHistory(getState(combat) ?? state, `Mark skipped ${combatant.id}`),
    combatant.id,
    { userId: requestUser.id, reason: "gm-mark-skipped" },
  );
  if (!result.changed) throw new Error(localize("NDI.Lifecycle.AdministrativeRejected"));
  result.state.sourceLinkedTiming = reviewSourceLinkedAdministrativeBoundary(
    result.state.sourceLinkedTiming,
    {
      combatantId: combatant.id,
      round: result.state.round,
      reason: "administrative-skip",
    },
  );
  result.state = finishActivationObservation(result.state, combatant.id);
  await persistState(combat, result.state, "mark-turn-skipped");
  await clearNativeTurn(combat);
  if (result.state.lifecycle?.status === LIFECYCLE_STATUS.COMPLETE) {
    await maybeAutoAdvance(combat, result.state);
  }
  return result.state;
}

async function markCombatantReview(combat, state, payload, requestUser) {
  if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
  const combatant = getCombatant(combat, payload.combatantId);
  if (!combatant) throw new Error(localize("NDI.Error.InvalidCombatant"));
  const result = markTurnReview(
    withHistory(getState(combat) ?? state, `Mark review ${combatant.id}`),
    combatant.id,
  );
  if (!result.changed) throw new Error(localize("NDI.Lifecycle.AdministrativeRejected"));
  result.state.sourceLinkedTiming = reviewSourceLinkedAdministrativeBoundary(
    result.state.sourceLinkedTiming,
    {
      combatantId: combatant.id,
      round: result.state.round,
      reason: "administrative-review",
    },
  );
  result.state = finishActivationObservation(result.state, combatant.id);
  await persistState(combat, result.state, "mark-lifecycle-review");
  return result.state;
}

async function placementApply(combat, state, payload, requestUser) {
  if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
  const combatant = getCombatant(combat, payload.combatantId);
  if (!combatant) throw new Error(localize("NDI.Error.InvalidCombatant"));

  let live = getState(combat) ?? state;
  if (
    payload.expectedRevision != null &&
    Number(payload.expectedRevision) !== Number(live.revision ?? 0)
  ) {
    live = pushPlacementAudit(live, "placement-stale-request-rejected", {
      combatantId: shortId(combatant.id),
      revision: String(live.revision ?? 0),
      reason: "revision-mismatch",
    });
    await persistState(combat, live, "placement-stale");
    throw new Error(localize("NDI.Placement.StateChanged"));
  }

  const targetPhase = payload.targetPhase;
  if (!Object.values(PLACEMENTS).includes(targetPhase)) {
    throw new Error(localize("NDI.Placement.InvalidTarget"));
  }

  const mode = payload.mode === PLACEMENT_MODES.NEXT_ROUND
    ? PLACEMENT_MODES.NEXT_ROUND
    : PLACEMENT_MODES.CURRENT_ROUND;
  const side = combatantSide(combatant);
  const options = evaluatePlacementOptions(live, combatant.id, { side });

  live = pushPlacementAudit(live, "placement-correction-requested", {
    combatantId: shortId(combatant.id),
    sourcePhase: options.sourcePhase,
    targetPhase,
    mode,
    round: String(live.round),
    userId: shortId(requestUser.id),
  });

  if (mode === PLACEMENT_MODES.NEXT_ROUND) {
    const queued = queueNextRoundCorrection(withHistory(live, `Queue placement ${combatant.id}`), combatant.id, targetPhase, {
      userId: requestUser.id,
      replace: Boolean(payload.replace),
    });
    if (!queued.ok) {
      if (queued.requiresReplaceConfirm && !payload.replace) {
        throw new Error(localize("NDI.Placement.QueueExists"));
      }
      throw new Error(localize("NDI.Placement.CorrectionRejected"));
    }
    await persistState(combat, queued.state, "placement-queue");
    notify("info", localize("NDI.Placement.CorrectionQueued"));
    return;
  }

  const opt = options.currentRoundOptions.find((entry) => entry.phase === targetPhase);
  if (!opt?.allowed) {
    live = pushPlacementAudit(live, "placement-correction-rejected", {
      combatantId: shortId(combatant.id),
      targetPhase,
      reason: opt?.reason ?? "unsafe",
      userId: shortId(requestUser.id),
    });
    await persistState(combat, live, "placement-rejected");
    throw new Error(localize("NDI.Placement.CorrectionRejected"));
  }

  const sourcePhase = options.sourcePhase;
  let next = withHistory(live, `Place ${combatant.id} → ${targetPhase}`);
  const phaseInstanceBefore = next.lifecycle?.phaseInstanceId ?? null;

  // Leave current open phase roster when moving away from the active phase.
  if (
    next.lifecycle &&
    [LIFECYCLE_STATUS.OPEN, LIFECYCLE_STATUS.COMPLETE].includes(next.lifecycle.status) &&
    next.lifecycle.roster?.includes(combatant.id) &&
    sourcePhase === next.phase &&
    targetPhase !== next.phase
  ) {
    const left = leaveOpenRoster(next, combatant.id, { userId: requestUser.id });
    if (!left.changed && left.reason === "turn-completed") {
      throw new Error(localize("NDI.Placement.TurnCompleted"));
    }
    next = left.state;
    if (next.lifecycle?.timing) {
      next.lifecycle.timing = markPriorityResolved(next.lifecycle.timing, combatant.id);
      next.lifecycle.timing = recomputePriorityGate(next.lifecycle.timing, next.lifecycle);
    }
    next = pushPlacementAudit(next, "placement-current-phase-left", {
      combatantId: shortId(combatant.id),
      sourcePhase,
      targetPhase,
      phaseInstanceId: shortId(phaseInstanceBefore),
    });
  }

  next = applyCurrentRoundPlacement(next, combatant.id, targetPhase, {
    userId: requestUser.id,
    originalPhase: sourcePhase,
    method:
      targetPhase === PLACEMENTS.PENDING
        ? PLACEMENT_METHODS.GM_PENDING_RESET
        : PLACEMENT_METHODS.GM_CURRENT,
  });

  // Join current open phase when destination is the active phase.
  if (
    destinationIsCurrent(next, targetPhase) &&
    next.lifecycle &&
    next.lifecycle.status === LIFECYCLE_STATUS.OPEN
  ) {
    const total = resultForCurrentRound(next, combatant.id)?.total ?? null;
    const joined = appendToOpenRoster(next, combatant.id, { initiativeTotal: total });
    next = joined.state;
    if (joined.changed) {
      next = pushPlacementAudit(next, "placement-current-phase-joined", {
        combatantId: shortId(combatant.id),
        targetPhase,
        phaseInstanceId: shortId(next.lifecycle.phaseInstanceId),
      });
      await persistState(combat, next, "placement-join");
      const reconciled = reconcileTimingState(combat, next, { reason: "placement-join" });
      next = reconciled.state;
    }
  } else if (next.lifecycle && [LIFECYCLE_STATUS.OPEN, LIFECYCLE_STATUS.COMPLETE].includes(next.lifecycle.status)) {
    const reconciled = reconcileTimingState(combat, next, { reason: "placement-correction" });
    next = reconciled.state;
  }

  // Guarantee: correction never creates a new phaseInstanceId by itself.
  if (
    phaseInstanceBefore &&
    next.lifecycle?.phaseInstanceId &&
    next.lifecycle.phaseInstanceId !== phaseInstanceBefore
  ) {
    next.lifecycle.phaseInstanceId = phaseInstanceBefore;
  }

  // Placement is administrative and never starts timing. If it removes the
  // currently operated combatant from active workflow, retain and close time.
  next = finishActivationObservation(next, combatant.id);
  await persistState(combat, next, "placement-apply");
  notify("info", localize("NDI.Placement.CorrectionApplied"));
}

async function placementQueue(combat, state, payload, requestUser) {
  return placementApply(combat, state, { ...payload, mode: PLACEMENT_MODES.NEXT_ROUND }, requestUser);
}

async function placementCancelQueue(combat, state, payload, requestUser) {
  if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
  const combatant = getCombatant(combat, payload.combatantId);
  if (!combatant) throw new Error(localize("NDI.Error.InvalidCombatant"));
  const live = getState(combat) ?? state;
  const result = cancelQueuedCorrection(withHistory(live, `Cancel queued placement ${combatant.id}`), combatant.id, {
    userId: requestUser.id,
  });
  if (!result.ok) throw new Error(localize("NDI.Placement.NoQueue"));
  await persistState(combat, result.state, "placement-cancel-queue");
  notify("info", localize("NDI.Placement.CorrectionCancelled"));
}

export function getPlacementEditorProjection(combat, combatantId) {
  const state = getState(combat);
  if (!state?.enabled) return null;
  const combatant = getCombatant(combat, combatantId);
  if (!combatant) return null;
  return buildEditorProjection(state, combatantId, {
    side: combatantSide(combatant),
    revision: state.revision,
  });
}

export function getCombatantControlsProjection(combat, combatantId) {
  const state = getState(combat);
  if (!state?.enabled) return null;
  const combatant = getCombatant(combat, combatantId);
  if (!combatant) return null;
  const lifecycle = state.lifecycle;
  const turn = lifecycle?.turns?.[combatant.id] ?? null;
  const boundaryBusy =
    turn?.startStatus === BOUNDARY_STATUS.PROCESSING ||
    turn?.endStatus === BOUNDARY_STATUS.PROCESSING;
  const lifecycleMutationBusy = [
    LIFECYCLE_STATUS.PREPARING,
    LIFECYCLE_STATUS.STARTING,
    LIFECYCLE_STATUS.ENDING,
  ].includes(lifecycle?.status);
  const lifecycleAvailable = Boolean(lifecycle?.roster?.includes(combatant.id) && turn);
  const reopenEligibility = lifecycleAvailable
    ? evaluateReopenEligibility(lifecycle, combatant.id, { isGM: true, enforce: isTimingEnforced() })
    : { allowed: false, requiresOverride: false };
  const placement = buildEditorProjection(state, combatant.id, {
    side: combatantSide(combatant),
    revision: state.revision,
  });
  return {
    combatantId: combatant.id,
    round: Number(state.round ?? 1),
    phase: state.phase,
    lane: combatantPhase(state, combatant.id, combatantSide(combatant)),
    inspection: lifecycleAvailable ? buildLifecycleInspection(lifecycle, combatant.id) : null,
    placement,
    actions: {
      processStart:
        lifecycleAvailable &&
        [LIFECYCLE_STATUS.OPEN, LIFECYCLE_STATUS.COMPLETE].includes(lifecycle.status) &&
        turn.startStatus === BOUNDARY_STATUS.PENDING,
      retryStart: lifecycleAvailable && canRetryStartBoundary(lifecycle, combatant.id),
      endTurn: lifecycleAvailable && canEndTurn(lifecycle, combatant.id),
      retryEnd: lifecycleAvailable && canRetryEndBoundary(lifecycle, combatant.id),
      reopen:
        lifecycleAvailable &&
        canReopenTurn(lifecycle, combatant.id) &&
        reopenEligibility.allowed,
      reopenRequiresTimingOverride: Boolean(reopenEligibility.requiresOverride),
      markComplete:
        lifecycleAvailable &&
        !boundaryBusy &&
        !lifecycleMutationBusy &&
        (!(turn.endStatus === BOUNDARY_STATUS.COMPLETED && turn.endProcessed) ||
          turn.administrativeStatus === "review"),
      markSkipped:
        lifecycleAvailable &&
        !boundaryBusy &&
        !lifecycleMutationBusy &&
        ![BOUNDARY_STATUS.COMPLETED, BOUNDARY_STATUS.SKIPPED].includes(turn.endStatus),
      markReview: lifecycleAvailable && !boundaryBusy && !lifecycleMutationBusy,
      resetAwaiting:
        state.phase === PHASES.INITIATIVE && combatantSide(combatant) === "party",
    },
  };
}

/**
 * Authoritative GM reconciliation after a condition item change.
 * Serialized through the combat mutation queue.
 */
export async function reconcileTimingFromConditionHook(item) {
  if (!isPrimaryGM()) return;
  if (!isTimingEnforced()) return;
  const actor = item?.actor;
  if (!actor) return;
  const combat = getCombat();
  const state = getState(combat);
  if (!combat || !state?.enabled || !state.lifecycle) return;
  if (state.lifecycle.status !== LIFECYCLE_STATUS.OPEN) {
    // Preserve interrupted/manual-review; do not activate timing controls.
    return;
  }
  const affected = [...combat.combatants].some((c) => c.actor?.id === actor.id);
  if (!affected) return;

  return runCombatMutation(combat.id, async () => {
    const live = getState(combat);
    if (!live?.enabled || live.lifecycle?.status !== LIFECYCLE_STATUS.OPEN) return;
    const result = reconcileTimingState(combat, live, { reason: "condition-hook" });
    if (result.changed) {
      await persistState(combat, result.state, "timing-condition-reconcile");
    }
  });
}

async function dispatchGMRequest(payload) {
  const requestUser = validateRequestUser(payload);
  if (isGmEntryRequest(payload.type)) {
    requireRequestUserIsGm(requestUser);
  }
  if (payload.type === REQUESTS.START) {
    return await startDynamicInitiative(payload);
  }

  const combat = game.combats.get(payload.combatId) ?? getCombat();
  const state = getState(combat);
  if (!combat || !state?.enabled) throw new Error(localize("NDI.Error.NotActive"));

  switch (payload.type) {
    case REQUESTS.PROMPT:
      return await promptInitiative(combat, state);
    case REQUESTS.SUBMIT_ROLL:
      return await submitInitiativeResult(combat, state, payload, requestUser);
    case REQUESTS.SET_DC:
      if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
      return await changeDC(combat, state, payload);
    case REQUESTS.SET_SKILL:
      if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
      return await changeSuggestedSkill(combat, state, payload);
    case REQUESTS.SET_PHASE:
      if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
      return await changePhase(combat, state, payload);
    case REQUESTS.CLAIM:
      return await claimTurn(combat, state, payload, requestUser);
    case REQUESTS.END_TURN:
      return await endTurn(combat, state, payload, requestUser);
    case REQUESTS.START_TURN_NOW:
      return await processCombatantStartNow(combat, state, payload, requestUser);
    case REQUESTS.RETRY_COMBATANT_START:
      return await processCombatantStartNow(combat, state, payload, requestUser, { retry: true });
    case REQUESTS.RETRY_COMBATANT_END:
      return await retryCombatantEnd(combat, state, payload, requestUser);
    case REQUESTS.REOPEN_TURN:
      return await reopenCombatantTurn(combat, state, payload, requestUser);
    case REQUESTS.MARK_TURN_COMPLETE:
      return await markCombatantComplete(combat, state, payload, requestUser);
    case REQUESTS.MARK_TURN_SKIPPED:
      return await markCombatantSkipped(combat, state, payload, requestUser);
    case REQUESTS.MARK_LIFECYCLE_REVIEW:
      return await markCombatantReview(combat, state, payload, requestUser);
    case REQUESTS.END_REMAINING:
      if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
      return await endRemainingTurns(combat, state, requestUser);
    case REQUESTS.PROCESS_END_REMAINING:
      if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
      return await processEndRemainingAndAdvance(combat, state, requestUser);
    case REQUESTS.FORCE_ADVANCE:
      if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
      return await forceAdvance(combat, state, requestUser);
    case REQUESTS.ACK_LIFECYCLE_MIGRATION:
      if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
      return await acknowledgeLifecycleMigration(combat, state, requestUser);
    case REQUESTS.RETRY_FAILED_START:
      if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
      return await retryFailedStart(combat, state);
    case REQUESTS.SKIP_FAILED_START:
      if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
      return await skipFailedStartHandler(combat, state);
    case REQUESTS.RETRY_FAILED_END:
      if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
      return await retryFailedEnd(combat, state);
    case REQUESTS.SKIP_FAILED_END:
      if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
      return await skipFailedEndHandler(combat, state);
    case REQUESTS.DELAY:
    case REQUESTS.MOVE_REARGUARD:
      return await delayCombatant(combat, state, payload, requestUser);
    case REQUESTS.MARK_ACTED:
      if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
      return await markCombatantActed(combat, state, payload, requestUser);
    case REQUESTS.UNDO:
      if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
      return await undo(combat, state);
    case REQUESTS.END_COMBAT:
      if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
      return await endDynamicCombat(combat, state);
    case REQUESTS.TIMING_ALLOW_DELAY_ONCE:
      return await timingAllowDelayOnce(combat, state, payload, requestUser);
    case REQUESTS.TIMING_MOVE_REARGUARD:
      return await delayCombatant(
        combat,
        state,
        { ...payload, type: REQUESTS.MOVE_REARGUARD, gmMove: true },
        requestUser,
      );
    case REQUESTS.TIMING_RESOLVE_PRIORITY:
      return await timingResolvePriority(combat, state, payload, requestUser);
    case REQUESTS.TIMING_SKIP_PRIORITY:
      return await timingSkipPriority(combat, state, payload, requestUser);
    case REQUESTS.TIMING_REOPEN_CONFUSED:
      return await timingReopenConfused(combat, state, payload, requestUser);
    case REQUESTS.TIMING_RESUME_CURRENT_ONCE:
      return await timingResumeCurrentOnce(combat, state, payload, requestUser);
    case REQUESTS.TIMING_CLEAR_OVERRIDE:
      return await timingClearOverride(combat, state, payload, requestUser);
    case REQUESTS.TIMING_RECONCILE:
      return await timingReconcileRequest(combat, state, requestUser);
    case REQUESTS.REACTION_TOGGLE:
      return await toggleReaction(combat, state, payload, requestUser);
    case REQUESTS.GROUP_COMPANION:
    case REQUESTS.GROUP_SQUAD:
    case REQUESTS.GROUP_UNLINK:
    case REQUESTS.GROUP_SPLIT:
    case REQUESTS.GROUP_IDENTICAL:
      return await changeGroups(combat, state, payload, requestUser);
    case REQUESTS.PLACEMENT_APPLY:
      return await placementApply(combat, state, payload, requestUser);
    case REQUESTS.PLACEMENT_QUEUE:
      return await placementQueue(combat, state, payload, requestUser);
    case REQUESTS.PLACEMENT_CANCEL_QUEUE:
      return await placementCancelQueue(combat, state, payload, requestUser);
    case REQUESTS.COUNTDOWN_SET:
      if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
      return await setCountdown(combat, state, payload, requestUser);
    case REQUESTS.COUNTDOWN_CLEAR:
      if (!requestUser.isGM) throw new Error(localize("NDI.Error.GmOnly"));
      return await clearCountdown(combat, state, payload, requestUser);
    case REQUESTS.TOGGLE_ACTIVATION_TIMER:
      return await toggleActivationTimer(combat, state, payload, requestUser);
    default:
      throw new Error(`Unknown NelTempo request: ${payload.type}`);
  }
}

export async function handleGMRequest(payload) {
  if (!isPrimaryGM()) return;

  const combatId = payload?.combatId ?? getCombat()?.id ?? "global";
  return runCombatMutation(combatId, async () => {
    try {
      return await dispatchGMRequest(payload);
    } catch (error) {
      console.error(`${MODULE_ID} | Request failed`, {
        type: payload?.type,
        combatId: shortId(payload?.combatId),
        reason: error?.message ?? "request-failed",
      });
      notify("error", error.message ?? "NelTempo request failed.");
      // Whoever clicked has to know as well, or their button seems dead.
      if (payload?.userId && payload.userId !== game.user?.id) {
        game.socket?.emit?.(SOCKET_NAME, { type: "request-refused", userId: payload.userId, message: error?.message ?? "" });
      }
    }
  });
}

/**
 * Local request entry used by UI and `game.dynamicInitiative`.
 * START / PROMPT reject non-GM callers locally without emitting a socket request.
 * Authoritative GM checks still run again in dispatch on the primary GM.
 */
export async function requestAction(type, data = {}) {
  if (isGmEntryRequest(type) && !game.user?.isGM) {
    const message = localize("NDI.Error.GmOnly");
    notify("error", message);
    return { ok: false, reason: "gm-only", error: new Error(message) };
  }

  const combat = getCombat();
  // Give the requesting player a chance to return to the turn before
  // dispatch. Authority checks and turn processing still run on the GM.
  if (type === REQUESTS.END_TURN && combat && game.nelaction?.beforeEndTurn) {
    const state = getState(combat);
    const id = data.combatantId ?? state?.activeCombatantId;
    const ids = [id, ...(state && id ? followersOf(state, id) : [])];
    const group = ids.map(key => combat.combatants.get(key)).filter(Boolean);
    if (!await game.nelaction.beforeEndTurn(combat, group)) return { ok: false, reason: "return-to-turn" };
  }
  const payload = socketPayload(type, { combatId: combat?.id ?? null, ...data });
  if (isPrimaryGM()) return handleGMRequest(payload);
  game.socket.emit(SOCKET_NAME, payload);
}

/** @internal Exported for focused authority tests. */
export async function dispatchGMRequestForTests(payload) {
  return dispatchGMRequest(payload);
}

export function socketHandler(payload, senderId) {
  if (!payload || typeof payload !== "object") return;
  if (payload.type === "show-initiative-prompt") {
    Hooks.callAll(`${MODULE_ID}.showPrompt`, payload);
    return;
  }
  if (payload.type === "request-refused") {
    // Only a GM decides on requests; Foundry gives the real sender.
    if (!game.users?.get?.(senderId)?.isGM) return;
    if (payload.userId === game.user?.id && typeof payload.message === "string" && payload.message) notify("warn", payload.message);
    return;
  }
  if (isPrimaryGM()) void handleGMRequest(payload);
}

export function partyRollRecipients(combat) {
  const recipients = new Set();
  for (const combatant of combat.combatants) {
    if (combatantSide(combatant) !== "party" || isUnavailable(combatant)) continue;
    for (const user of activePlayerOwners(combatant)) recipients.add(user.id);
  }
  return recipients;
}

/** Finalize running observations when the world setting is turned off. */
export async function handleActivationTrackingSettingChanged(enabled) {
  if (enabled !== false || !isPrimaryGM()) return;
  const combat = getCombat();
  if (!combat) return;
  return runCombatMutation(combat.id, async () => {
    const state = getState(combat);
    if (!state?.enabled) return;
    const finalized = finishAllActivationObservations(state);
    if (finalized.changed) {
      await persistState(combat, finalized.state, "activation-timing-disabled");
    }
  });
}

/** Close a stale active segment after its Combatant document is removed. */
export async function reconcileActivationTimingAfterCombatantDeletion(combat = getCombat()) {
  if (!isPrimaryGM() || !combat) return;
  return runCombatMutation(combat.id, async () => {
    const state = getState(combat);
    if (!state?.enabled) return;
    const result = reconcileActivationTiming(state.activationTiming, {
      liveCombatantIds: combatantIdList(combat),
      trackingEnabled: isActivationTrackingEnabled(),
    });
    if (!result.changed) return;
    const next = structuredClone(state);
    next.activationTiming = result.timing;
    await persistState(combat, next, "activation-timing-combatant-removed");
  });
}

/**
 * On ready/reload: convert uncertain Processing lifecycle entries to interrupted,
 * then reconcile live condition timing without replaying boundaries.
 */
export async function reconcileLifecycleOnReady() {
  if (!isPrimaryGM()) return;
  const combat = getCombat();
  let state = getState(combat);
  if (!combat || !state?.enabled) return;

  const timingReconciled = reconcileActivationTiming(state.activationTiming, {
    liveCombatantIds: combatantIdList(combat),
    trackingEnabled: isActivationTrackingEnabled(),
  });
  if (timingReconciled.changed) {
    const next = structuredClone(state);
    next.activationTiming = timingReconciled.timing;
    await persistState(combat, next, "activation-timing-reload-reconcile");
    state = next;
  }

  if (!state.lifecycle) return;

  const lc = state.lifecycle;
  const uncertain =
    [LIFECYCLE_STATUS.STARTING, LIFECYCLE_STATUS.ENDING, LIFECYCLE_STATUS.PREPARING].includes(lc.status) ||
    Object.values(lc.turns ?? {}).some(
      (t) =>
        t.startStatus === BOUNDARY_STATUS.PROCESSING || t.endStatus === BOUNDARY_STATUS.PROCESSING,
    );

  if (uncertain) {
    const { interruptUncertainProcessing } = await import("./lifecycle.js");
    const next = structuredClone(state);
    next.lifecycle = interruptUncertainProcessing(next.lifecycle);
    await persistState(combat, next, "lifecycle-restored");
    lifecycleDiag("lifecycle-restored", combat, next, { reason: "reload-interrupt" });
    notify("warn", localize("NDI.Lifecycle.Interrupted"));
    return;
  }

  // Open phase: recompute live conditions, restore badges/overrides, no boundary replay.
  if (lc.status === LIFECYCLE_STATUS.OPEN || lc.status === LIFECYCLE_STATUS.COMPLETE) {
    const result = reconcileTimingState(combat, state, { reason: "reload" });
    if (result.changed) {
      await persistState(combat, result.state, "timing-reload-reconcile");
      lifecycleDiag("timing-state-reconciled", combat, result.state, { reason: "reload" });
    }
  }
}
