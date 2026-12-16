import { DOCK_LAYOUTS, MODULE_ID, PHASE_BAR_LAYOUTS, REQUESTS, SETTINGS, TIMING_MODES } from "./constants.js";
import { findPhaseRecord, phaseDurationMs } from "./phase-timing.js";
import { chooseNelTempoAction, confirmNelTempoAction } from "./confirmation.js";
import { getCombatantControlsProjection, getPlacementEditorProjection, requestAction } from "./controller.js";
import { formatCountdownDisplay, sanitizeCountdown } from "./countdown.js";
import { rollDynamicInitiative } from "./initiative.js";
import {
  canEndTurn,
  canReopenTurn,
  combatantLifecycleUiStatus,
  endCandidates,
  getCombatantLifecycleStatus,
  isLifecyclePhase,
  isTurnEndedComplete,
  lifecycleProgress,
  LIFECYCLE_STATUS,
  phaseAdvanceReady,
  retryableEndCandidates,
  retryableStartCandidates,
} from "./lifecycle.js";
import { shouldGuardIncompletePhase } from "./controller.js";
import { PLACEMENT_MODES, PLACEMENTS, placementForCurrentRound, queuedCorrectionFor } from "./placement-editor.js";
import { activateCombatantPortrait, panToCombatant } from "./portrait-activation.js";
import { bindPortraitFallback, patchInnerHTML, portraitSrc } from "./dom-patch.js";
import {
  currentPhaseBarScalePercent,
  currentPortraitScalePercent,
  isTextEntryTarget,
  resolvedPhaseBarLayoutNow,
} from "./presentation.js";
import { PHASES, combatantPhase, nextPhase, phaseForResult, resultForCurrentRound } from "./state.js";
import { sourceLinkedInspection } from "./source-linked-timing.js";
import {
  activationDurationMs,
  formatActivationDuration,
  formatActivationDurationAria,
} from "./activation-timing.js";
import { isTimingEnforced } from "./timing-service.js";
import {
  evaluateDelayEligibility,
  evaluateEndTurnEligibility,
  evaluateReopenEligibility,
  timingBadgeFor,
} from "./timing.js";
import {
  activePlayerOwners,
  canUserSeeCombatant,
  combatantSide,
  currentPortraitSize,
  escapeHTML,
  getCombat,
  getCombatant,
  getState,
  isUnavailable,
  isUnconscious,
  displayCombatantName as combatantName,
  displayPortraitFor as portraitFor,
  ownedPartyCombatants,
  standardSkillChoices,
  suggestedSkillFor,
  userCanOwnCombatant,
} from "./utils.js";

const DOCK_ID = "ndi-dock";
const SIDEBAR_ID = "ndi-sidebar";
const LAUNCHER_ID = "ndi-launcher";
const MODAL_CLASS = "ndi-initiative-modal";
const DRAG_KEY = `${MODULE_ID}.dock-position`;
const SIDEBAR_DRAG_KEY = `${MODULE_ID}.sidebar-position`;
/** Portrait cards in either layout: carousel `.ndi-portrait` or side-bar `.ndi-side-card`. */
const PORTRAIT_CARD_SELECTOR = ".ndi-portrait[data-combatant-id], .ndi-side-card[data-combatant-id]";
const openPromptIds = new Set();
let overflowMenuCloser = null;
let activationTimerInterval = null;

function activationTimerPresentationEnabled() {
  try {
    return (
      game.settings.get(MODULE_ID, SETTINGS.TRACK_ACTIVATION_TIME) !== false &&
      game.settings.get(MODULE_ID, SETTINGS.SHOW_ACTIVATION_TIMER) !== false
    );
  } catch (_error) {
    return true;
  }
}

function phaseTimingModeActive() {
  try {
    return game.settings.get(MODULE_ID, SETTINGS.TIMING_MODE) === TIMING_MODES.PHASE;
  } catch (_error) {
    return false;
  }
}

/** Phase timing mode: the current phase's stopwatch (ticks while the phase is running). */
function phaseTimerHTML(state) {
  if (!activationTimerPresentationEnabled() || !phaseTimingModeActive()) return "";
  const record = findPhaseRecord(state.activationTiming?.phases, state.lifecycle?.phaseInstanceId);
  if (!record) return "";
  const duration = phaseDurationMs(record);
  const running = record.activeSince != null && Number.isFinite(Number(record.activeSince));
  const since = running ? ` data-active-since="${Number(record.activeSince)}"` : "";
  return `<span class="ndi-activation-timer ndi-phase-timer${running ? "" : " is-stopped"}" role="timer" aria-live="off" aria-label="${escapeHTML(formatActivationDurationAria(duration))}" data-total-ms="${Number(record.totalMs) || 0}"${since}>${escapeHTML(formatActivationDuration(duration))}</span>`;
}

export function stopActivationTimerTicker() {
  if (activationTimerInterval != null) clearInterval(activationTimerInterval);
  activationTimerInterval = null;
}

export function activationTimerTickerRunningForTests() {
  return activationTimerInterval != null;
}

function updateActivationTimerElements(root, now = Date.now()) {
  const timers = [...(root?.querySelectorAll?.(".ndi-activation-timer[data-active-since]") ?? [])];
  for (const timer of timers) {
    const record = {
      totalMs: Number(timer.dataset.totalMs),
      activationCount: 1,
      activeSince: Number(timer.dataset.activeSince),
    };
    const duration = activationDurationMs(record, now);
    timer.textContent = formatActivationDuration(duration);
    timer.setAttribute("aria-label", formatActivationDurationAria(duration));
  }
  return timers.length;
}

function syncActivationTimerTicker(root) {
  stopActivationTimerTicker();
  if (!activationTimerPresentationEnabled()) return;
  if (updateActivationTimerElements(root) === 0) return;
  activationTimerInterval = setInterval(() => {
    const mounted = document.getElementById(DOCK_ID) || document.getElementById(SIDEBAR_ID);
    if (!mounted || updateActivationTimerElements(root) === 0) {
      stopActivationTimerTicker();
    }
  }, 1000);
}

function t(key, data) {
  try {
    return data ? game.i18n.format(key, data) : game.i18n.localize(key);
  } catch (_error) {
    return key;
  }
}

function phaseLabel(phase) {
  const key = {
    [PHASES.INITIATIVE]: "NDI.Phase.Initiative",
    [PHASES.VANGUARD]: "NDI.Phase.Vanguard",
    [PHASES.ENEMY]: "NDI.Phase.Enemy",
    [PHASES.REARGUARD]: "NDI.Phase.Rearguard",
  }[phase];
  return key ? t(key) : phase;
}

function isTurnFinished(state, combatantId) {
  if (state.lifecycle) {
    const status = getCombatantLifecycleStatus(state.lifecycle, combatantId);
    return status.resolvedForAdvancement || status.legacyEndedPending || status.endedFlag;
  }
  return Boolean(state.acted?.[combatantId]);
}

function isPortraitTurnEnded(state, combatantId) {
  if (!state.lifecycle) return Boolean(state.acted?.[combatantId]);
  return isTurnEndedComplete(state.lifecycle, combatantId);
}

function lifecycleIsOpen(state) {
  return state.lifecycle?.status === LIFECYCLE_STATUS.OPEN;
}

function lifecycleBusy(state) {
  const status = state.lifecycle?.status;
  return [LIFECYCLE_STATUS.PREPARING, LIFECYCLE_STATUS.STARTING, LIFECYCLE_STATUS.ENDING].includes(status);
}

/** Combatants the local user may see: GM-hidden ones are left out for players. */
function visibleCombatants(combat) {
  return [...(combat?.combatants ?? [])].filter((combatant) => canUserSeeCombatant(combatant));
}

/** Ids used for on-screen progress counts, so players never count hidden combatants. */
function displayCombatantIds(combat) {
  return visibleCombatants(combat).map((combatant) => combatant.id);
}

function phaseCombatants(combat, state) {
  const combatants = visibleCombatants(combat).filter((combatant) => !isUnavailable(combatant));
  switch (state.phase) {
    case PHASES.INITIATIVE:
      return combatants.filter((combatant) => combatantSide(combatant) === "party");
    case PHASES.VANGUARD:
      return combatants.filter(
        (combatant) => combatantPhase(state, combatant.id, combatantSide(combatant)) === PHASES.VANGUARD,
      );
    case PHASES.ENEMY:
      return combatants.filter(
        (combatant) => combatantPhase(state, combatant.id, combatantSide(combatant)) === PHASES.ENEMY,
      );
    case PHASES.REARGUARD:
      return combatants.filter(
        (combatant) => combatantPhase(state, combatant.id, combatantSide(combatant)) === PHASES.REARGUARD,
      );
    default:
      return [];
  }
}

function canUserClaim(combatant, state) {
  if (isTurnFinished(state, combatant.id)) return false;
  if (lifecycleBusy(state)) return false;
  // Free switching: another active combatant no longer blocks claim.
  if (state.phase === PHASES.ENEMY) return game.user.isGM;
  return game.user.isGM || userCanOwnCombatant(game.user, combatant);
}

function canUserEndTurn(combatant, state) {
  if (!isLifecyclePhase(state.phase) || !state.lifecycle) return false;
  if (!canEndTurn(state.lifecycle, combatant.id)) return false;
  const enforce = isTimingEnforced();
  const eligibility = evaluateEndTurnEligibility(state.lifecycle, combatant.id, { enforce });
  if (!eligibility.allowed) return false;
  if (game.user.isGM) return true;
  return userCanOwnCombatant(game.user, combatant);
}

function canUserReopen(combatant, state) {
  if (!isLifecyclePhase(state.phase) || !state.lifecycle) return false;
  if (!canReopenTurn(state.lifecycle, combatant.id)) return false;
  const lifecycleStatus = getCombatantLifecycleStatus(state.lifecycle, combatant.id);
  if (!game.user.isGM && (lifecycleStatus.turnComplete || lifecycleStatus.turnSkipped)) return false;
  const enforce = isTimingEnforced();
  const eligibility = evaluateReopenEligibility(state.lifecycle, combatant.id, {
    isGM: game.user.isGM,
    enforce,
  });
  if (!eligibility.allowed) return false;
  // Players cannot use the generic reopen for Confused turns.
  if (eligibility.requiresOverride && !game.user.isGM) return false;
  if (eligibility.requiresOverride && game.user.isGM) return false; // use dedicated control
  if (game.user.isGM) return true;
  return userCanOwnCombatant(game.user, combatant);
}

function endTurnDisabledReason(combatant, state) {
  if (!state.lifecycle) return null;
  const turn = state.lifecycle.turns?.[combatant.id];
  const start = turn?.startStatus;
  if (start && start !== "completed" && start !== "skipped") {
    if (start === "failed" || start === "interrupted") return t("NDI.Lifecycle.Status.Review");
    return t("NDI.Lifecycle.Status.StartPending");
  }
  const eligibility = evaluateEndTurnEligibility(state.lifecycle, combatant.id, {
    enforce: isTimingEnforced(),
  });
  if (eligibility.allowed) return null;
  if (eligibility.reason === "waiting-for-confused") return t("NDI.Timing.ResolveConfusedFirst");
  if (eligibility.reason === "waiting-for-priority-combatant") return t("NDI.Timing.WaitingForPriority");
  return t("NDI.Lifecycle.CannotEndTurn");
}

function delayEligibilityFor(combatant, state) {
  return evaluateDelayEligibility(state.lifecycle, combatant.id, { enforce: isTimingEnforced() });
}

function timingBadgeLabel(key) {
  switch (key) {
    case "must-act-first":
      return t("NDI.Timing.MustActFirst");
    case "waiting-confused":
      return t("NDI.Timing.WaitingConfused");
    case "delay-blocked-grabbed":
      return t("NDI.Timing.DelayBlockedGrabbed");
    case "delay-blocked-restrained":
      return t("NDI.Timing.DelayBlockedRestrained");
    case "delay-blocked-confused":
      return t("NDI.Timing.DelayBlockedConfused");
    case "gm-override":
      return t("NDI.Timing.GmOverride");
    case "resume-allowed":
      return t("NDI.Timing.ResumeAllowed");
    default:
      return null;
  }
}

/**
 * Portrait overlay badges for forced-order / override only.
 * Delay-blocked reasons stay on the Delay control tooltip — they must not
 * cover the portrait image.
 */
function isPortraitOverlayBadge(key) {
  return (
    key === "must-act-first" ||
    key === "waiting-confused" ||
    key === "gm-override" ||
    key === "resume-allowed"
  );
}

function portraitOverlayBadgeClass(key) {
  if (key === "must-act-first") return "is-priority-badge";
  if (key === "waiting-confused") return "is-waiting-badge";
  if (key === "gm-override" || key === "resume-allowed") return "is-override-badge";
  return "";
}

function delayTooltip(combatant, state) {
  const eligibility = delayEligibilityFor(combatant, state);
  if (eligibility.allowed) return t("NDI.Control.Delay");
  if (eligibility.blockReason === "confused") return t("NDI.Timing.CannotDelayConfused");
  if (eligibility.blockReason === "restrained") return t("NDI.Timing.CannotDelayRestrained");
  if (eligibility.blockReason === "grabbed") return t("NDI.Timing.CannotDelayGrabbed");
  return t("NDI.Timing.DelayBlocked");
}

function statusFor(combatant, state) {
  if (state.phase === PHASES.INITIATIVE) {
    const result = resultForCurrentRound(state, combatant.id);
    if (!result) return t("NDI.Status.AwaitingRoll");
    if (result.forced) return phaseLabel(result.phase);
    return `${result.label ?? result.skill}: ${result.total} · ${phaseLabel(result.phase)}`;
  }
  if (isUnconscious(combatant)) return t("NDI.Status.UnconsciousRearguard");
  if (lifecycleBusy(state)) return t("NDI.Lifecycle.StartingPhase").replace("…", "");
  if (state.lifecycle?.status === LIFECYCLE_STATUS.ENDING) return t("NDI.Lifecycle.EndingPhase");
  if (state.lifecycle) {
    const life = getCombatantLifecycleStatus(state.lifecycle, combatant.id);
    if (life.needsReview) return t("NDI.Lifecycle.Status.Review");
    if (life.turnSkipped) return t("NDI.Lifecycle.Status.Skipped");
    if (life.turnComplete) return t("NDI.Control.Ended");
  } else if (isTurnFinished(state, combatant.id)) {
    return t("NDI.Control.Ended");
  }
  const badge = timingBadgeFor(state.lifecycle, combatant.id, { enforce: isTimingEnforced() });
  // Priority / override status only — Delay Blocked is conveyed by the Delay control.
  if (isPortraitOverlayBadge(badge)) {
    const badgeLabel = timingBadgeLabel(badge);
    if (badgeLabel) return badgeLabel;
  }
  if (state.activeCombatantId === combatant.id) return t("NDI.Status.ActiveTurn");
  if (state.delayed?.[combatant.id]) return t("NDI.Status.DelayedRearguard");
  return t("NDI.Status.Ready");
}

function portraitClasses(combatant, state, baseClass = "ndi-portrait") {
  const classes = [baseClass];
  if (state.activeCombatantId === combatant.id) classes.push("is-active");
  if (isTurnFinished(state, combatant.id) || state.acted?.[combatant.id]) classes.push("is-acted");
  if (state.delayed?.[combatant.id]) classes.push("is-delayed");
  const resultPhase = resultForCurrentRound(state, combatant.id)?.phase;
  if (resultPhase) classes.push(`is-${resultPhase}`);
  if (isUnconscious(combatant)) classes.push("is-unconscious");
  if (isPortraitTurnEnded(state, combatant.id) || getCombatantLifecycleStatus(state.lifecycle, combatant.id)?.turnSkipped) {
    classes.push("is-ended");
  }
  const badge = timingBadgeFor(state.lifecycle, combatant.id, { enforce: isTimingEnforced() });
  if (badge === "must-act-first") classes.push("is-priority");
  if (badge === "waiting-confused") classes.push("is-waiting-priority");
  if (badge?.startsWith("delay-blocked")) classes.push("is-delay-blocked");
  if (badge === "gm-override" || badge === "resume-allowed") classes.push("is-timing-override");
  if (isLocallyControlledCombatant(combatant)) classes.push("is-token-controlled");
  return classes.join(" ");
}

/**
 * Exact scene/token pair currently controlled by this client.
 */
function isLocallyControlledCombatant(combatant) {
  try {
    const canvasRef = canvas;
    if (!canvasRef?.ready || !canvasRef.scene) return false;
    const tokenId = combatant.tokenId ?? combatant.token?.id;
    const sceneId = combatant.sceneId ?? combatant.token?.parent?.id ?? combatant.token?.scene?.id;
    if (!tokenId || !sceneId) return false;
    if (String(canvasRef.scene.id) !== String(sceneId)) return false;
    const controlled = canvasRef.tokens?.controlled ?? [];
    return controlled.some((token) => token?.id === tokenId && !token.destroyed);
  } catch (_error) {
    return false;
  }
}

function portraitHTML(combatant, state) {
  const result = resultForCurrentRound(state, combatant.id);
  const ownerCanRoll = game.user.isGM || userCanOwnCombatant(game.user, combatant);
  const life = state.lifecycle
    ? getCombatantLifecycleStatus(state.lifecycle, combatant.id)
    : null;
  const finished = Boolean(life?.resolvedForAdvancement || life?.legacyEndedPending);
  const showEndedBadge = Boolean(life?.turnComplete || life?.turnSkipped);
  const rollButton =
    state.phase === PHASES.INITIATIVE &&
    ownerCanRoll &&
    !isUnconscious(combatant) &&
    combatantPhase(state, combatant.id, combatantSide(combatant)) === PLACEMENTS.PENDING
      ? `<button type="button" class="ndi-mini-button" data-action="roll" data-combatant-id="${combatant.id}" aria-label="${escapeHTML(t("NDI.Control.Roll"))}">
           <i class="fa-solid fa-dice-d20"></i> ${escapeHTML(t("NDI.Control.Roll"))}
         </button>`
      : "";

  let delayButton = "";
  if (state.phase === PHASES.VANGUARD && !finished && ownerCanRoll && lifecycleIsOpen(state)) {
    const delayOk = delayEligibilityFor(combatant, state).allowed;
    const tip = delayTooltip(combatant, state);
    delayButton = `<button type="button" class="ndi-icon-button" data-action="delay" data-combatant-id="${combatant.id}" title="${escapeHTML(tip)}" aria-label="${escapeHTML(tip)}" ${delayOk ? "" : "disabled aria-disabled=\"true\""}>
           <i class="fa-solid fa-arrow-down"></i>
         </button>`;
  }

  // GM shortcut: unresolved → End Turn (native); resolved → Restore when reopenable.
  // Never use a silent mark-ended without processing.
  const gmCorrect = game.user.isGM && !life?.needsReview && state.phase !== PHASES.INITIATIVE && lifecycleIsOpen(state)
    ? `<button type="button" class="ndi-icon-button ndi-gm-correct" data-action="${finished ? "reopen-turn" : "end-turn"}" data-combatant-id="${combatant.id}" title="${finished ? escapeHTML(t("NDI.Control.RestoreTurn")) : escapeHTML(t("NDI.Control.EndTurn"))}" aria-label="${finished ? escapeHTML(t("NDI.Control.RestoreTurn")) : escapeHTML(t("NDI.Control.EndTurn"))}" ${finished && !canUserReopen(combatant, state) ? "disabled aria-disabled=\"true\"" : ""}>
         <i class="fa-solid ${finished ? "fa-rotate-left" : "fa-check"}"></i>
       </button>`
    : "";

  const placementEdit = game.user.isGM
    ? `<button type="button" class="ndi-icon-button ndi-placement-edit" data-action="edit-placement" data-combatant-id="${combatant.id}" title="${escapeHTML(t("NDI.Placement.Edit"))}" aria-label="${escapeHTML(t("NDI.Placement.Edit"))}">
           <i class="fa-solid fa-pen-to-square" aria-hidden="true"></i>
           <span class="ndi-sr-only">${escapeHTML(t("NDI.Placement.Edit"))}</span>
         </button>`
    : "";

  const queue = game.user.isGM ? queuedCorrectionFor(state, combatant.id) : null;
  const placement = placementForCurrentRound(state, combatant.id);
  let placementHint = "";
  if (queue) {
    placementHint = `<span class="ndi-placement-hint" title="${escapeHTML(t("NDI.Placement.NextRoundHint", { phase: placementPhaseLabel(queue.targetPhase) }))}">${escapeHTML(t("NDI.Placement.NextRoundShort", { phase: placementPhaseLabel(queue.targetPhase) }))}</span>`;
  } else if (placement?.method) {
    placementHint = `<span class="ndi-placement-hint" title="${escapeHTML(t("NDI.Placement.GmCorrected"))}">${escapeHTML(t("NDI.Placement.GmCorrectedShort"))}</span>`;
  }  const resultBadge = result && Number.isFinite(Number(result.total))
    ? `<span class="ndi-result-badge">${result.total}</span>`
    : "";
  const endedBadge = showEndedBadge
    ? `<span class="ndi-ended-badge" aria-hidden="true"><i class="fa-solid fa-check"></i></span>`
    : "";
  const lifecyclePip = lifecycleStatusPip(combatant, state);
  const activationRecord = state.activationTiming?.records?.[combatant.id];
  const activationActiveSince = Number(activationRecord?.activeSince);
  const showActivationTimer = Boolean(
    activationTimerPresentationEnabled() &&
    activationRecord?.activeSince != null &&
    Number.isFinite(activationActiveSince) &&
    activationActiveSince >= 0,
  );
  const activationTimer = showActivationTimer
    ? (() => {
        const duration = activationDurationMs(activationRecord);
        return `<span class="ndi-activation-timer" role="timer" aria-live="off" aria-label="${escapeHTML(formatActivationDurationAria(duration))}" data-total-ms="${Number(activationRecord.totalMs) || 0}" data-active-since="${activationActiveSince}">${escapeHTML(formatActivationDuration(duration))}</span>`;
      })()
    : "";

  const badgeKey = timingBadgeFor(state.lifecycle, combatant.id, { enforce: isTimingEnforced() });
  const showOverlay = isPortraitOverlayBadge(badgeKey);
  const badgeText = showOverlay ? timingBadgeLabel(badgeKey) : null;
  const badgeClass = showOverlay ? portraitOverlayBadgeClass(badgeKey) : "";
  const timingBadge = badgeText
    ? `<span class="ndi-timing-badge ${badgeClass}" title="${escapeHTML(badgeText)}" aria-hidden="true">${escapeHTML(badgeText)}</span>`
    : "";

  let turnControls = "";
  if (isLifecyclePhase(state.phase) && state.lifecycle?.roster?.includes(combatant.id)) {
    if (canUserEndTurn(combatant, state)) {
      turnControls = `<button type="button" class="ndi-end-turn-btn ndi-primary" data-action="end-turn" data-combatant-id="${combatant.id}" title="${escapeHTML(t("NDI.Control.EndTurn"))}" aria-label="${escapeHTML(t("NDI.Control.EndTurn"))}">
        <i class="fa-solid fa-check"></i> ${escapeHTML(t("NDI.Control.EndTurn"))}
      </button>`;
    } else if (!finished && canEndTurn(state.lifecycle, combatant.id)) {
      const why = endTurnDisabledReason(combatant, state);
      if (why) {
        turnControls = `<button type="button" class="ndi-end-turn-btn" data-action="end-turn" data-combatant-id="${combatant.id}" title="${escapeHTML(why)}" aria-label="${escapeHTML(why)}" disabled aria-disabled="true">
          <i class="fa-solid fa-check"></i> ${escapeHTML(t("NDI.Control.EndTurn"))}
        </button>`;
      }
    } else if (canUserReopen(combatant, state)) {
      turnControls = `<button type="button" class="ndi-reopen-turn-btn" data-action="reopen-turn" data-combatant-id="${combatant.id}" title="${escapeHTML(t("NDI.Control.ReopenTurn"))}" aria-label="${escapeHTML(t("NDI.Control.ReopenTurn"))}">
        <i class="fa-solid fa-rotate-left"></i> ${escapeHTML(t("NDI.Control.ReopenTurn"))}
      </button>`;
    } else if (life?.turnComplete || life?.turnSkipped) {
      const reopenEval = evaluateReopenEligibility(state.lifecycle, combatant.id, {
        isGM: game.user.isGM,
        enforce: isTimingEnforced(),
      });
      if (game.user.isGM && reopenEval.requiresOverride) {
        turnControls = `<button type="button" class="ndi-reopen-turn-btn" data-action="timing-reopen-confused" data-combatant-id="${combatant.id}" title="${escapeHTML(t("NDI.Timing.ReopenConfusedTurn"))}" aria-label="${escapeHTML(t("NDI.Timing.ReopenConfusedTurn"))}">
          <i class="fa-solid fa-rotate-left"></i> ${escapeHTML(t("NDI.Timing.ReopenConfusedTurn"))}
        </button>`;
      } else if (life.turnSkipped) {
        turnControls = `<span class="ndi-ended-label">${escapeHTML(t("NDI.Lifecycle.Status.Skipped"))}</span>`;
      } else if (life.needsReview) {
        turnControls = `<span class="ndi-ended-label">${escapeHTML(t("NDI.Lifecycle.Status.Review"))}</span>`;
      } else {
        turnControls = `<span class="ndi-ended-label">${escapeHTML(t("NDI.Control.Ended"))}</span>`;
      }
    } else if (life?.needsReview) {
      turnControls = `<span class="ndi-ended-label">${escapeHTML(t("NDI.Lifecycle.Status.Review"))}</span>`;
    }
  }

  const gmTiming =
    game.user.isGM && lifecycleIsOpen(state) && isLifecyclePhase(state.phase)
      ? gmTimingMenuHTML(combatant, state)
      : "";

  const portraitTip = game.user.isGM
    ? t("NDI.Portrait.ActivateAndEditTip")
    : t("NDI.Portrait.ActivateToken");

  return `<article class="${portraitClasses(combatant, state)}" data-combatant-id="${combatant.id}">
    <button type="button" class="ndi-portrait-main" data-action="activate-portrait" data-combatant-id="${combatant.id}" title="${escapeHTML(portraitTip)}" aria-label="${escapeHTML(portraitTip)}">
      <span class="ndi-image-wrap">
        <img src="${escapeHTML(portraitSrc(portraitFor(combatant)))}" alt="${escapeHTML(combatantName(combatant))}" draggable="false">
        ${resultBadge}
        ${endedBadge}
        ${lifecyclePip}
        ${timingBadge}
        ${isLocallyControlledCombatant(combatant) ? `<span class="ndi-token-selected" title="${escapeHTML(t("NDI.Portrait.TokenSelected"))}" aria-label="${escapeHTML(t("NDI.Portrait.TokenSelected"))}"><i class="fa-solid fa-crosshairs" aria-hidden="true"></i></span>` : ""}
      </span>
      ${activationTimer}
      <span class="ndi-name">${escapeHTML(combatantName(combatant))}</span>
      <span class="ndi-status">${escapeHTML(statusFor(combatant, state))}</span>
    </button>
    <span class="ndi-card-actions">${rollButton}${delayButton}${gmCorrect}${placementEdit}</span>
    <div class="ndi-turn-controls">${turnControls}${gmTiming}${placementHint}</div>
  </article>`;
}

function gmTimingMenuHTML(combatant, state) {
  const record = state.lifecycle?.timing?.combatants?.[combatant.id];
  const hasBlock = Boolean(record?.delayBlocked);
  const hasOverride = Boolean(record?.gmOverride && !record.gmOverride.consumed);
  const gateActive = Boolean(state.lifecycle?.timing?.priorityGate?.active);
  const finished = isTurnFinished(state, combatant.id);
  if (!hasBlock && !hasOverride && !gateActive && !record?.confused) return "";

  let buttons = "";
  if (hasBlock && state.phase === PHASES.VANGUARD && !finished) {
    buttons += `<button type="button" class="ndi-timing-btn" data-action="timing-allow-delay" data-combatant-id="${combatant.id}" title="${escapeHTML(t("NDI.Timing.AllowDelayOnce"))}">${escapeHTML(t("NDI.Timing.AllowDelayOnce"))}</button>`;
    buttons += `<button type="button" class="ndi-timing-btn" data-action="timing-move-rearguard" data-combatant-id="${combatant.id}" title="${escapeHTML(t("NDI.Timing.MoveToRearguard"))}">${escapeHTML(t("NDI.Timing.MoveToRearguard"))}</button>`;
  }
  if (record?.confused && !finished && gateActive) {
    buttons += `<button type="button" class="ndi-timing-btn" data-action="timing-resolve-priority" data-combatant-id="${combatant.id}" title="${escapeHTML(t("NDI.Timing.ResolvePriority"))}">${escapeHTML(t("NDI.Timing.ResolvePriority"))}</button>`;
    buttons += `<button type="button" class="ndi-timing-btn" data-action="timing-skip-priority" data-combatant-id="${combatant.id}" title="${escapeHTML(t("NDI.Timing.SkipPriority"))}">${escapeHTML(t("NDI.Timing.SkipPriority"))}</button>`;
  }
  if (gateActive && !record?.confused && !finished) {
    buttons += `<button type="button" class="ndi-timing-btn" data-action="timing-resume-once" data-combatant-id="${combatant.id}" title="${escapeHTML(t("NDI.Timing.ResumeCurrentOnce"))}">${escapeHTML(t("NDI.Timing.ResumeCurrentOnce"))}</button>`;
  }
  if (hasOverride) {
    buttons += `<button type="button" class="ndi-timing-btn" data-action="timing-clear-override" data-combatant-id="${combatant.id}" title="${escapeHTML(t("NDI.Timing.ClearOverride"))}">${escapeHTML(t("NDI.Timing.ClearOverride"))}</button>`;
  }
  if (!buttons) return "";
  return `<div class="ndi-timing-menu" aria-label="${escapeHTML(t("NDI.Timing.MenuTitle"))}">${buttons}</div>`;
}

function initiativeZoneHTML({ label, zone, combatants, state, icon }) {
  const cards = combatants.length
    ? combatants.map((combatant) => portraitHTML(combatant, state)).join("")
    : `<span class="ndi-zone-empty">${escapeHTML(t("NDI.Zone.None"))}</span>`;
  return `<section class="ndi-initiative-zone is-${zone}-zone">
    <div class="ndi-zone-title"><i class="fa-solid ${icon}"></i> ${escapeHTML(label)}</div>
    <div class="ndi-zone-portraits">${cards}</div>
  </section>`;
}

function initiativeStageHTML(combatants, state) {
  const vanguard = [];
  const awaiting = [];
  const rearguard = [];

  for (const combatant of combatants) {
    const phase = combatantPhase(state, combatant.id, combatantSide(combatant));
    if (phase === PHASES.REARGUARD) rearguard.push(combatant);
    else if (phase === PHASES.VANGUARD) vanguard.push(combatant);
    else awaiting.push(combatant);
  }

  return `<div class="ndi-initiative-stage">
    ${initiativeZoneHTML({ label: phaseLabel(PHASES.VANGUARD), zone: "vanguard", combatants: vanguard, state, icon: "fa-forward" })}
    ${initiativeZoneHTML({ label: t("NDI.Sidebar.AwaitingRoll"), zone: "awaiting", combatants: awaiting, state, icon: "fa-dice-d20" })}
    ${initiativeZoneHTML({ label: phaseLabel(PHASES.REARGUARD), zone: "rearguard", combatants: rearguard, state, icon: "fa-shield" })}
  </div>`;
}

function portraitStageHTML(combatants, state) {
  if (state.phase === PHASES.INITIATIVE) return initiativeStageHTML(combatants, state);
  return `<div class="ndi-portraits ${combatants.length ? "" : "is-empty"}">
    ${combatants.length
      ? combatants.map((combatant) => portraitHTML(combatant, state)).join("")
      : `<p>${escapeHTML(t("NDI.Dock.NoCombatants"))}</p>`}
  </div>`;
}

function phaseProgressHTML(combat, state) {
  if (!isLifecyclePhase(state.phase) || !state.lifecycle) return "";
  const status = state.lifecycle.status;
  if (status === LIFECYCLE_STATUS.PREPARING || status === LIFECYCLE_STATUS.STARTING) {
    return `<div class="ndi-phase-progress is-busy" role="status">${escapeHTML(t("NDI.Lifecycle.StartingPhase"))}</div>`;
  }
  if (status === LIFECYCLE_STATUS.ENDING) {
    return `<div class="ndi-phase-progress is-busy" role="status">${escapeHTML(t("NDI.Lifecycle.EndingPhase"))}</div>`;
  }
  if (status === LIFECYCLE_STATUS.ERROR || status === LIFECYCLE_STATUS.INTERRUPTED) {
    return `<div class="ndi-phase-progress is-error" role="status">${escapeHTML(t("NDI.Lifecycle.Interrupted"))}</div>`;
  }
  const progress = lifecycleProgress(state.lifecycle, {
    combatantIds: displayCombatantIds(combat),
  });
  const endedLabel = t("NDI.Lifecycle.EndedProgress", { ended: progress.ended, total: progress.total });
  const reviewLabel =
    progress.review > 0
      ? ` · ${t("NDI.Lifecycle.ReviewProgress", { count: progress.review })}`
      : "";
  if (progress.complete || status === LIFECYCLE_STATUS.COMPLETE) {
    return `<div class="ndi-phase-progress is-complete" role="status">
      <i class="fa-solid fa-flag-checkered"></i> ${escapeHTML(t("NDI.Lifecycle.PhaseComplete"))}
      · ${escapeHTML(endedLabel)}${escapeHTML(reviewLabel)}
    </div>`;
  }
  return `<div class="ndi-phase-progress" role="status">
    ${escapeHTML(endedLabel)}${escapeHTML(reviewLabel)}
    · ${escapeHTML(t("NDI.Lifecycle.WaitingFor", { count: progress.remaining.length }))}
  </div>`;
}

function countdownPillHTML(state) {
  const display = formatCountdownDisplay(state.countdown, state.round);
  if (!display) {
    if (!game.user.isGM) return "";
    return `<button type="button" class="ndi-countdown-pill is-empty" data-action="edit-countdown" title="${escapeHTML(t("NDI.Countdown.Add"))}" aria-label="${escapeHTML(t("NDI.Countdown.Add"))}">
      <i class="fa-solid fa-hourglass-start" aria-hidden="true"></i>
      <span>${escapeHTML(t("NDI.Countdown.Add"))}</span>
    </button>`;
  }
  const nowClass = display.isNow ? " is-now" : "";
  const interactive = game.user.isGM
    ? ` data-action="edit-countdown" title="${escapeHTML(display.text)}" aria-label="${escapeHTML(t("NDI.Countdown.Edit"))}: ${escapeHTML(display.text)}"`
    : ` title="${escapeHTML(display.text)}" aria-label="${escapeHTML(display.text)}"`;
  const tag = game.user.isGM ? "button" : "div";
  const typeAttr = game.user.isGM ? ' type="button"' : "";
  return `<${tag}${typeAttr} class="ndi-countdown-pill${nowClass}"${interactive}>
      <i class="fa-solid fa-hourglass-half" aria-hidden="true"></i>
      <span class="ndi-countdown-text">${escapeHTML(display.text)}</span>
    </${tag}>`;
}

function compactProgressText(combat, state) {
  if (!isLifecyclePhase(state.phase) || !state.lifecycle) return "";
  const progress = lifecycleProgress(state.lifecycle, {
    combatantIds: displayCombatantIds(combat),
  });
  return `${progress.ended}/${progress.total}`;
}

function gmPrimaryPhaseButtonHTML(combat, state) {
  const lifecycle = state.lifecycle;
  const progress = lifecycle
    ? lifecycleProgress(lifecycle, { combatantIds: displayCombatantIds(combat) })
    : null;
  const phaseComplete = lifecycle?.status === LIFECYCLE_STATUS.COMPLETE || progress?.complete;
  const busy = lifecycleBusy(state);

  if (state.phase === PHASES.INITIATIVE) {
    return `<button type="button" class="ndi-primary" data-action="prompt" title="${escapeHTML(t("NDI.Control.PromptInitiative"))}">
      <i class="fa-solid fa-dice-d20"></i> ${escapeHTML(t("NDI.Control.PromptInitiative"))}
    </button>`;
  }

  if (isLifecyclePhase(state.phase) && lifecycle) {
    if (phaseComplete && !busy) {
      return `<button type="button" class="ndi-primary" data-action="advance-phase" title="${escapeHTML(t("NDI.Control.AdvancePhase"))}">
        <i class="fa-solid fa-forward-step"></i> ${escapeHTML(t("NDI.Control.NextPhase"))}
      </button>`;
    }
    if (!phaseComplete && !busy) {
      return `<button type="button" data-action="apply-phase" ${progress && !progress.complete ? "disabled" : ""} title="${escapeHTML(phaseLabel(nextPhase(state.phase)))}">
        <i class="fa-solid fa-forward-step"></i> ${escapeHTML(t("NDI.Control.NextPhase"))}
      </button>`;
    }
    return "";
  }

  return `<button type="button" class="ndi-primary" data-action="apply-phase" title="${escapeHTML(phaseLabel(nextPhase(state.phase)))}">
    <i class="fa-solid fa-forward-step"></i> ${escapeHTML(t("NDI.Control.NextPhase"))}
  </button>`;
}

function gmOverflowItemsHTML(combat, state) {
  const lifecycle = state.lifecycle;
  const progress = lifecycle
    ? lifecycleProgress(lifecycle, { combatantIds: displayCombatantIds(combat) })
    : null;
  const open = lifecycle?.status === LIFECYCLE_STATUS.OPEN;
  const busy = lifecycleBusy(state);
  const recovery = gmRecoveryControlsHTML(state);
  let items = "";

  if (state.phase === PHASES.INITIATIVE) {
    items += `<label class="ndi-field ndi-overflow-field">DC <input type="number" min="0" max="99" value="${state.enemyDC}" data-action="dc"></label>`;
    items += `<label class="ndi-field ndi-overflow-field">Skill
      <select data-action="suggested-skill">${skillOptionsHTML(state.suggestedSkill)}</select>
    </label>`;
  }

  if (isLifecyclePhase(state.phase) && lifecycle && open && progress && !progress.complete) {
    items += `<button type="button" data-action="end-remaining" ${busy ? "disabled" : ""} title="${escapeHTML(t("NDI.Control.EndRemaining"))}">
      <i class="fa-solid fa-check-double"></i> ${escapeHTML(t("NDI.Control.EndRemaining"))}
    </button>`;
    items += `<button type="button" data-action="force-advance" ${busy ? "disabled" : ""} title="${escapeHTML(t("NDI.Control.ForceAdvance"))}">
      <i class="fa-solid fa-bolt"></i> ${escapeHTML(t("NDI.Control.ForceAdvance"))}
    </button>`;
  }

  items += recovery;
  items += `<button type="button" data-action="move-active-rearguard" ${state.phase === PHASES.VANGUARD && !busy ? "" : "disabled"}>
    <i class="fa-solid fa-arrow-down"></i> ${escapeHTML(t("NDI.Control.Rearguard"))}
  </button>`;
  items += `<button type="button" data-action="undo"><i class="fa-solid fa-rotate-left"></i> ${escapeHTML(t("NDI.Control.Undo"))}</button>`;
  items += `<button type="button" class="ndi-danger" data-action="end-combat"><i class="fa-solid fa-flag-checkered"></i> ${escapeHTML(t("NDI.Control.End"))}</button>`;
  return items;
}

function gmCompactControlsHTML(combat, state) {
  const primary = gmPrimaryPhaseButtonHTML(combat, state);
  return `<div class="ndi-gm-controls is-compact">
    ${primary}
    <div class="ndi-overflow">
      <button type="button" class="ndi-overflow-toggle" data-action="toggle-overflow" title="${escapeHTML(t("NDI.Control.MoreActions"))}" aria-label="${escapeHTML(t("NDI.Control.MoreActions"))}" aria-haspopup="menu" aria-expanded="false">
        <i class="fa-solid fa-ellipsis" aria-hidden="true"></i>
      </button>
      <div class="ndi-overflow-menu" role="menu" hidden>
        ${gmOverflowItemsHTML(combat, state)}
      </div>
    </div>
  </div>`;
}

function bottomBarHTML(combat, state) {
  const layout = resolvedPhaseBarLayoutNow();
  const phaseScale = currentPhaseBarScalePercent() / 100;
  const progress = compactProgressText(combat, state);
  const dc = state.phase === PHASES.INITIATIVE ? ` · ${escapeHTML(t("NDI.Dock.DC", { dc: state.enemyDC }))}` : "";
  const progressBit = progress ? ` · ${progress}` : "";
  const reactionNote =
    state.phase === PHASES.ENEMY && layout === PHASE_BAR_LAYOUTS.FULL
      ? '<span class="ndi-reaction-note"><i class="fa-solid fa-shield-halved"></i> Reactions resolve normally</span>'
      : "";

  if (layout === PHASE_BAR_LAYOUTS.COMPACT) {
    const playerControls = playerCompactControlsHTML(combat, state);
    const gmControls = game.user.isGM ? gmCompactControlsHTML(combat, state) : "";
    return `<footer class="ndi-bottom-bar ndi-drag-handle is-compact" data-phase-layout="compact" style="--ndi-phase-bar-scale:${phaseScale}" title="${escapeHTML(t("NDI.Dock.DragHint"))}">
      <div class="ndi-compact-status" title="${escapeHTML(`${t("NDI.Phase." + (state.phase === PHASES.INITIATIVE ? "Initiative" : state.phase === PHASES.VANGUARD ? "Vanguard" : state.phase === PHASES.ENEMY ? "Enemy" : "Rearguard"))}`)}">
        <span class="ndi-round-phase">${escapeHTML(t("NDI.Dock.RoundShort", { round: state.round }))} · ${escapeHTML(phaseLabel(state.phase))}${progressBit}${dc}</span>
        ${phaseTimerHTML(state)}
        ${countdownPillHTML(state)}
      </div>
      ${playerControls}
      ${gmControls}
    </footer>`;
  }

  return `<footer class="ndi-bottom-bar ndi-drag-handle is-full" data-phase-layout="full" style="--ndi-phase-bar-scale:${phaseScale}" title="${escapeHTML(t("NDI.Dock.DragHint"))}">
    <div class="ndi-status-row">
      <div class="ndi-round-phase">${escapeHTML(t("NDI.Dock.RoundPhase", { round: state.round, phase: phaseLabel(state.phase) }))}${dc}</div>
      ${phaseTimerHTML(state)}
      ${countdownPillHTML(state)}
    </div>
    ${phaseProgressHTML(combat, state)}
    ${reactionNote}
    ${playerActiveControlsHTML(combat, state)}
    ${gmControlsHTML(combat, state)}
  </footer>`;
}

function gmControlsHTML(combat, state) {
  if (!game.user.isGM) return "";
  const initiativeControls = state.phase === PHASES.INITIATIVE
    ? `<label class="ndi-field">DC <input type="number" min="0" max="99" value="${state.enemyDC}" data-action="dc"></label>
       <label class="ndi-field">Skill
         <select data-action="suggested-skill">${skillOptionsHTML(state.suggestedSkill)}</select>
       </label>
       <button type="button" data-action="prompt"><i class="fa-solid fa-dice-d20"></i> ${escapeHTML(t("NDI.Control.PromptInitiative"))}</button>`
    : "";

  const lifecycle = state.lifecycle;
  const progress = lifecycle
    ? lifecycleProgress(lifecycle, { combatantIds: displayCombatantIds(combat) })
    : null;
  const phaseComplete = lifecycle?.status === LIFECYCLE_STATUS.COMPLETE || progress?.complete;
  const open = lifecycle?.status === LIFECYCLE_STATUS.OPEN;
  const busy = lifecycleBusy(state);
  const recovery = gmRecoveryControlsHTML(state);

  let phaseButtons = "";
  if (isLifecyclePhase(state.phase) && lifecycle) {
    if (open && progress && !progress.complete) {
      phaseButtons += `<button type="button" data-action="end-remaining" ${busy ? "disabled" : ""} title="${escapeHTML(t("NDI.Control.EndRemaining"))}">
        <i class="fa-solid fa-check-double"></i> ${escapeHTML(t("NDI.Control.EndRemaining"))}
      </button>`;
      phaseButtons += `<button type="button" data-action="force-advance" ${busy ? "disabled" : ""} title="${escapeHTML(t("NDI.Control.ForceAdvance"))}">
        <i class="fa-solid fa-bolt"></i> ${escapeHTML(t("NDI.Control.ForceAdvance"))}
      </button>`;
    }
    if (phaseComplete && !busy) {
      phaseButtons += `<button type="button" class="ndi-primary" data-action="advance-phase" title="${escapeHTML(t("NDI.Control.AdvancePhase"))}">
        <i class="fa-solid fa-forward-step"></i> ${escapeHTML(t("NDI.Control.AdvancePhase"))}
      </button>`;
    } else if (!isLifecyclePhase(state.phase) || state.phase === PHASES.INITIATIVE) {
      phaseButtons += `<button type="button" data-action="apply-phase" title="${escapeHTML(phaseLabel(nextPhase(state.phase)))}">
        <i class="fa-solid fa-forward-step"></i> ${escapeHTML(t("NDI.Control.NextPhase"))}
      </button>`;
    } else if (!phaseComplete && !busy) {
      phaseButtons += `<button type="button" data-action="apply-phase" ${progress && !progress.complete ? "disabled" : ""} title="${escapeHTML(phaseLabel(nextPhase(state.phase)))}">
        <i class="fa-solid fa-forward-step"></i> ${escapeHTML(t("NDI.Control.NextPhase"))}
      </button>`;
    }
  } else {
    phaseButtons = `<button type="button" data-action="apply-phase" title="${escapeHTML(phaseLabel(nextPhase(state.phase)))}">
      <i class="fa-solid fa-forward-step"></i> ${escapeHTML(t("NDI.Control.NextPhase"))}
    </button>`;
  }

  return `<div class="ndi-gm-controls is-full">
    ${initiativeControls}
    ${recovery}
    ${phaseButtons}
    <button type="button" data-action="move-active-rearguard" ${state.phase === PHASES.VANGUARD && !busy ? "" : "disabled"}>
      <i class="fa-solid fa-arrow-down"></i> ${escapeHTML(t("NDI.Control.Rearguard"))}
    </button>
    <button type="button" data-action="undo"><i class="fa-solid fa-rotate-left"></i> ${escapeHTML(t("NDI.Control.Undo"))}</button>
    <button type="button" class="ndi-danger" data-action="end-combat"><i class="fa-solid fa-flag-checkered"></i> ${escapeHTML(t("NDI.Control.End"))}</button>
  </div>`;
}

function eligibleOwnedEndTurnCombatants(combat, state) {
  return [...combat.combatants].filter(
    (combatant) => userCanOwnCombatant(game.user, combatant) && canUserEndTurn(combatant, state),
  );
}

function playerCompactControlsHTML(combat, state) {
  if (game.user.isGM) return "";
  const eligible = eligibleOwnedEndTurnCombatants(combat, state);
  if (eligible.length !== 1) return "";
  const combatant = eligible[0];
  return `<div class="ndi-active-controls is-compact">
    <button type="button" class="ndi-primary" data-action="end-turn" data-combatant-id="${combatant.id}" title="${escapeHTML(t("NDI.Control.EndTurn"))}">
      <i class="fa-solid fa-check"></i> ${escapeHTML(t("NDI.Control.EndTurn"))}
    </button>
  </div>`;
}

function playerActiveControlsHTML(combat, state) {
  // Players: only show End Turn / Delay for owned combatants — never GM recovery tools.
  if (game.user.isGM) {
    const combatant = getCombatant(combat, state.activeCombatantId);
    if (!combatant) return "";
    if (isTurnFinished(state, combatant.id)) return "";
    let delay = "";
    if (state.phase === PHASES.VANGUARD && lifecycleIsOpen(state)) {
      const delayOk = delayEligibilityFor(combatant, state).allowed;
      const tip = delayTooltip(combatant, state);
      delay = `<button type="button" data-action="delay" data-combatant-id="${combatant.id}" title="${escapeHTML(tip)}" ${delayOk ? "" : "disabled aria-disabled=\"true\""}><i class="fa-solid fa-arrow-down"></i> ${escapeHTML(t("NDI.Control.Delay"))}</button>`;
    }
    const endBtn = canUserEndTurn(combatant, state)
      ? `<button type="button" class="ndi-primary" data-action="end-turn" data-combatant-id="${combatant.id}"><i class="fa-solid fa-check"></i> ${escapeHTML(t("NDI.Control.EndTurn"))}</button>`
      : "";
    if (!delay && !endBtn) return "";
    return `<div class="ndi-active-controls">
      <strong>${escapeHTML(combatantName(combatant))}</strong>
      ${delay}
      ${endBtn}
    </div>`;
  }

  const eligible = eligibleOwnedEndTurnCombatants(combat, state);
  const combatant =
    eligible.length === 1
      ? eligible[0]
      : getCombatant(combat, state.activeCombatantId);
  if (!combatant || !userCanOwnCombatant(game.user, combatant)) return "";
  if (isTurnFinished(state, combatant.id) && eligible.length === 0) return "";

  let delay = "";
  if (state.phase === PHASES.VANGUARD && lifecycleIsOpen(state) && !isTurnFinished(state, combatant.id)) {
    const delayOk = delayEligibilityFor(combatant, state).allowed;
    const tip = delayTooltip(combatant, state);
    delay = `<button type="button" data-action="delay" data-combatant-id="${combatant.id}" title="${escapeHTML(tip)}" ${delayOk ? "" : "disabled aria-disabled=\"true\""}><i class="fa-solid fa-arrow-down"></i> ${escapeHTML(t("NDI.Control.Delay"))}</button>`;
  }
  const endBtn = canUserEndTurn(combatant, state)
    ? `<button type="button" class="ndi-primary" data-action="end-turn" data-combatant-id="${combatant.id}"><i class="fa-solid fa-check"></i> ${escapeHTML(t("NDI.Control.EndTurn"))}</button>`
    : "";
  if (!delay && !endBtn) return "";
  return `<div class="ndi-active-controls">
    <strong>${escapeHTML(combatantName(combatant))}</strong>
    ${delay}
    ${endBtn}
  </div>`;
}

const SUGGESTED_SKILLS = [
  "perception", "acrobatics", "arcana", "athletics", "crafting", "deception", "diplomacy",
  "intimidation", "medicine", "nature", "occultism", "performance", "religion", "society",
  "stealth", "survival", "thievery",
];

/** Skill name in the user's language, from PF2e's own skill labels. */
function skillLabel(slug) {
  const key = slug === "perception"
    ? "PF2E.PerceptionLabel"
    : CONFIG?.PF2E?.skills?.[slug]?.label ?? CONFIG?.PF2E?.skillList?.[slug];
  const text = key ? game.i18n.localize(key) : "";
  return text && text !== key ? text : slug.charAt(0).toUpperCase() + slug.slice(1);
}

function skillOptionsHTML(selected) {
  const skills = [["last-used", t("NDI.Skill.LastUsed")], ...SUGGESTED_SKILLS.map((slug) => [slug, skillLabel(slug)])];
  return skills
    .map(([slug, label]) => `<option value="${slug}" ${selected === slug ? "selected" : ""}>${escapeHTML(label)}</option>`)
    .join("");
}

function gmRecoveryControlsHTML(state) {
  if (!game.user.isGM || !state.lifecycle) return "";
  const status = state.lifecycle.status;
  if (status !== LIFECYCLE_STATUS.ERROR && status !== LIFECYCLE_STATUS.INTERRUPTED) return "";

  const startFailed = (state.lifecycle.start?.failedCombatants?.length ?? 0) > 0
    || Object.values(state.lifecycle.turns ?? {}).some(
      (t) => t.startStatus === "failed" || t.startStatus === "interrupted" || t.startStatus === "pending",
    );
  const endFailed = (state.lifecycle.end?.failedCombatants?.length ?? 0) > 0
    || Object.values(state.lifecycle.turns ?? {}).some(
      (t) => t.endStatus === "failed" || t.endStatus === "interrupted",
    );
  const endingContext =
    state.lifecycle.end?.status === "failed"
    || state.lifecycle.end?.status === "processing"
    || status === LIFECYCLE_STATUS.ENDING
    || (status === LIFECYCLE_STATUS.INTERRUPTED && state.lifecycle.end?.startedAt);

  if (endingContext || endFailed) {
    const retry = retryableEndCandidates(state.lifecycle).length
      ? `<button type="button" data-action="retry-failed-end" title="${escapeHTML(t("NDI.Control.RetryFailedEnd"))}">
        <i class="fa-solid fa-rotate"></i> ${escapeHTML(t("NDI.Control.RetryFailedEnd"))}
      </button>`
      : "";
    return `${retry}<button type="button" data-action="skip-failed-end" title="${escapeHTML(t("NDI.Control.SkipFailedEnd"))}">
        <i class="fa-solid fa-forward"></i> ${escapeHTML(t("NDI.Control.SkipFailedEnd"))}
      </button>`;
  }
  if (startFailed) {
    const retry = retryableStartCandidates(state.lifecycle).length
      ? `<button type="button" data-action="retry-failed-start" title="${escapeHTML(t("NDI.Control.RetryFailedStart"))}">
        <i class="fa-solid fa-rotate"></i> ${escapeHTML(t("NDI.Control.RetryFailedStart"))}
      </button>`
      : "";
    return `${retry}<button type="button" data-action="skip-failed-start" title="${escapeHTML(t("NDI.Control.SkipFailedStart"))}">
        <i class="fa-solid fa-forward"></i> ${escapeHTML(t("NDI.Control.SkipFailedStart"))}
      </button>`;
  }
  return "";
}

function restoreDockPosition(root, storageKey = DRAG_KEY) {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    if (!saved || !Number.isFinite(saved.left) || !Number.isFinite(saved.top)) return;
    root.style.left = `${saved.left}px`;
    root.style.top = `${saved.top}px`;
    root.style.transform = "none";
  } catch (_error) {
    // Ignore stale local state.
  }
}

function resetDockPosition(root) {
  root.style.left = "50%";
  root.style.top = `${game.settings.get(MODULE_ID, SETTINGS.VERTICAL_OFFSET)}px`;
  root.style.transform = "translateX(-50%)";
}

function enableDrag(root, { storageKey = DRAG_KEY, reset = resetDockPosition } = {}) {
  const handle = root.querySelector(".ndi-drag-handle");
  if (!handle) return;
  let origin = null;
  handle.addEventListener("pointerdown", (event) => {
    if (event.target.closest("button, input, select")) return;
    const rect = root.getBoundingClientRect();
    origin = { x: event.clientX, y: event.clientY, left: rect.left, top: rect.top };
    root.style.left = `${rect.left}px`;
    root.style.top = `${rect.top}px`;
    root.style.transform = "none";
    handle.setPointerCapture(event.pointerId);
  });
  handle.addEventListener("pointermove", (event) => {
    if (!origin) return;
    const left = Math.max(0, Math.min(window.innerWidth - root.offsetWidth, origin.left + event.clientX - origin.x));
    const top = Math.max(0, Math.min(window.innerHeight - 80, origin.top + event.clientY - origin.y));
    root.style.left = `${left}px`;
    root.style.top = `${top}px`;
  });
  handle.addEventListener("pointerup", (event) => {
    if (!origin) return;
    origin = null;
    handle.releasePointerCapture(event.pointerId);
    const rect = root.getBoundingClientRect();
    localStorage.setItem(storageKey, JSON.stringify({ left: rect.left, top: rect.top }));
  });
  handle.addEventListener("dblclick", (event) => {
    if (event.target.closest("button, input, select")) return;
    localStorage.removeItem(storageKey);
    reset(root);
  });
}


async function confirmEndCombat() {
  return confirmNelTempoAction({
    title: t("NDI.Title"),
    content: `${t("NDI.Control.End")}?`,
    diagnostic: "end-combat",
  });
}

function lifecycleStatusPip(combatant, state) {
  const status = combatantLifecycleUiStatus(state.lifecycle, combatant.id);
  if (!status) return "";
  const meta = {
    "start-pending": { icon: "fa-clock", tip: "NDI.Lifecycle.Status.StartPending", cls: "is-start-pending" },
    starting: { icon: "fa-spinner", tip: "NDI.Lifecycle.Status.Starting", cls: "is-starting" },
    ready: { icon: "fa-play", tip: "NDI.Lifecycle.Status.Ready", cls: "is-ready" },
    delayed: { icon: "fa-hourglass-half", tip: "NDI.Lifecycle.Status.Delayed", cls: "is-delayed" },
    ended: { icon: "fa-check", tip: "NDI.Lifecycle.Status.Ended", cls: "is-ended-pip" },
    review: { icon: "fa-triangle-exclamation", tip: "NDI.Lifecycle.Status.Review", cls: "is-review" },
    skipped: { icon: "fa-forward", tip: "NDI.Lifecycle.Status.Skipped", cls: "is-skipped" },
  }[status];
  if (!meta) return "";
  const tip = t(meta.tip);
  return `<span class="ndi-lifecycle-pip ${meta.cls}" title="${escapeHTML(tip)}" aria-label="${escapeHTML(tip)}"><i class="fa-solid ${meta.icon}" aria-hidden="true"></i></span>`;
}

function incompletePhaseNames(combat, state) {
  if (!state.lifecycle) return [];
  const names = [];
  const remaining = lifecycleProgress(state.lifecycle, {
    combatantIds: displayCombatantIds(combat),
  }).remaining;
  const ends = endCandidates(state.lifecycle);
  const ids = [...new Set([...remaining, ...ends])];
  for (const id of ids) {
    const c = getCombatant(combat, id);
    if (c) names.push(combatantName(c));
  }
  return names;
}

/**
 * GM phase-advance guard: Return / Process Remaining / Advance Without Processing.
 * Always offers force-advance to the GM. Falls back if DialogV2 cannot render.
 * @returns {"return"|"process"|"skip"|null}
 */
async function incompletePhaseGuardDialog(combat, state) {
  const names = incompletePhaseNames(combat, state);
  const list = names.map((n) => `<li>${escapeHTML(n)}</li>`).join("");
  const content = `<p>${escapeHTML(t("NDI.Lifecycle.CannotAdvancePhase"))}</p>
    <p>${escapeHTML(t("NDI.Lifecycle.IncompleteTurnsList"))}</p>
    <ul>${list || `<li>${escapeHTML(t("NDI.Lifecycle.IncompleteUnknown"))}</li>`}</ul>`;

  return chooseNelTempoAction({
    title: t("NDI.Lifecycle.CannotAdvanceTitle"),
    content,
    buttons: [
      {
        action: "return",
        label: t("NDI.Lifecycle.ReturnToPhase"),
        default: true,
      },
      {
        action: "process",
        label: t("NDI.Lifecycle.ProcessAndEndRemaining"),
      },
      {
        action: "skip",
        label: t("NDI.Lifecycle.AdvanceWithoutProcessing"),
      },
    ],
    defaultAction: "return",
    fallback: {
      message: `${t("NDI.Lifecycle.CannotAdvancePhase")}\n\n${names.join(", ")}\n\n${t("NDI.Lifecycle.DialogFallbackForce")}`,
      confirmedAction: "skip",
      cancelledAction: "return",
    },
    diagnostic: "phase-advance",
  });
}

function placementReasonText(reason) {
  switch (reason) {
    case "phase-already-ended":
      return t("NDI.Placement.PhaseEnded");
    case "turn-completed":
      return t("NDI.Placement.TurnCompleted");
    case "lifecycle-busy":
      return t("NDI.Placement.LifecycleBusy");
    case "pending-unsafe":
      return t("NDI.Placement.PendingUnsafe");
    case "already-there":
      return t("NDI.Placement.AlreadyThere");
    default:
      return t("NDI.Placement.QueueInstead");
  }
}

function placementPhaseLabel(phase) {
  switch (phase) {
    case PLACEMENTS.VANGUARD:
      return t("NDI.Phase.Vanguard");
    case PLACEMENTS.ENEMY:
      return t("NDI.Phase.Enemy");
    case PLACEMENTS.REARGUARD:
      return t("NDI.Phase.Rearguard");
    case PLACEMENTS.PENDING:
      return t("NDI.Placement.AwaitingRoll");
    default:
      return phase;
  }
}

function yesNo(value) {
  return value ? t("NDI.Common.Yes") : t("NDI.Common.No");
}

async function openLifecycleInspector(combatantId) {
  if (!game.user.isGM) return;
  const combat = getCombat();
  const combatant = getCombatant(combat, combatantId);
  const projection = getCombatantControlsProjection(combat, combatantId);
  const state = getState(combat);
  if (!combatant || !projection || !state) return;

  const result = resultForCurrentRound(state, combatantId);
  const currentResult = !result
    ? t("NDI.Placement.AwaitingRoll")
    : result.phase === PHASES.VANGUARD
      ? t("NDI.Inspector.Success")
      : result.phase === PHASES.REARGUARD
        ? t("NDI.Inspector.Failure")
        : placementPhaseLabel(result.phase);
  const life = projection.inspection;
  const sourceLinks = sourceLinkedInspection(state.sourceLinkedTiming, combatantId);
  const primaryGM = game.users?.activeGM ?? game.users
    ?.filter?.((user) => user.active && user.isGM)
    ?.sort?.((a, b) => String(a.id).localeCompare(String(b.id)))?.[0];
  const turnStatus = state.activeCombatantId === combatantId
    ? t("NDI.Inspector.TakingTurn")
    : life?.delayed
      ? t("NDI.Lifecycle.Status.Delayed")
      : life?.turnStatus ?? t("NDI.Inspector.NotInLifecycle");
  const boundaryRows = (label, boundary) => boundary
    ? `<section class="ndi-inspector-section">
        <h3>${escapeHTML(label)}</h3>
        <dl>
          <dt>${escapeHTML(t("NDI.Inspector.Claimed"))}</dt><dd>${escapeHTML(yesNo(boundary.claimed))}</dd>
          <dt>${escapeHTML(t("NDI.Inspector.Processed"))}</dt><dd>${escapeHTML(yesNo(boundary.processed))}</dd>
          <dt>${escapeHTML(t("NDI.Inspector.Completed"))}</dt><dd>${escapeHTML(yesNo(boundary.completed))}</dd>
          <dt>${escapeHTML(t("NDI.Inspector.Status"))}</dt><dd>${escapeHTML(boundary.status)}</dd>
          ${boundary.reason ? `<dt>${escapeHTML(t("NDI.Inspector.Reason"))}</dt><dd>${escapeHTML(boundary.reason)}</dd>` : ""}
        </dl>
      </section>`
    : "";
  const sourceLinkRows = sourceLinks.length
    ? `<section class="ndi-inspector-section">
        <h3>${escapeHTML(t("NDI.Inspector.SourceLinkedTiming"))}</h3>
        <ul>${sourceLinks.map((entry) =>
          `<li>${escapeHTML(t("NDI.Inspector.SourceLinkedEntry", {
            role: entry.role,
            boundary: entry.boundary ?? "review",
            round: entry.dueRound,
            status: entry.status,
          }))}${entry.reason ? ` — ${escapeHTML(entry.reason)}` : ""}</li>`,
        ).join("")}</ul>
      </section>`
    : "";
  const content = `<div class="ndi-lifecycle-inspector">
    <p><strong>${escapeHTML(combatantName(combatant))}</strong></p>
    <dl>
      <dt>${escapeHTML(t("NDI.Inspector.Phase"))}</dt><dd>${escapeHTML(phaseLabel(state.phase))}</dd>
      <dt>${escapeHTML(t("NDI.Inspector.CurrentResult"))}</dt><dd>${escapeHTML(currentResult)}</dd>
      <dt>${escapeHTML(t("NDI.Inspector.Lane"))}</dt><dd>${escapeHTML(placementPhaseLabel(projection.lane))}</dd>
      <dt>${escapeHTML(t("NDI.Inspector.TurnStatus"))}</dt><dd>${escapeHTML(turnStatus)}</dd>
      ${life?.originalPhase ? `<dt>${escapeHTML(t("NDI.Inspector.OriginalPhase"))}</dt><dd>${escapeHTML(phaseLabel(life.originalPhase))}</dd>` : ""}
      ${life?.resumePhase ? `<dt>${escapeHTML(t("NDI.Inspector.ResumeLane"))}</dt><dd>${escapeHTML(phaseLabel(life.resumePhase))}</dd>` : ""}
      <dt>${escapeHTML(t("NDI.Inspector.Round"))}</dt><dd>${escapeHTML(String(state.round))}</dd>
      <dt>${escapeHTML(t("NDI.Inspector.Authority"))}</dt><dd>${escapeHTML(primaryGM?.name ?? t("NDI.Inspector.NoPrimaryGM"))}</dd>
      ${life?.administrativeStatus ? `<dt>${escapeHTML(t("NDI.Inspector.Administrative"))}</dt><dd>${escapeHTML(life.administrativeStatus)}</dd>` : ""}
      ${life?.reopened ? `<dt>${escapeHTML(t("NDI.Inspector.Reopened"))}</dt><dd>${escapeHTML(yesNo(true))}</dd>` : ""}
    </dl>
    ${boundaryRows(t("NDI.Inspector.StartBoundary"), life?.start)}
    ${boundaryRows(t("NDI.Inspector.EndBoundary"), life?.end)}
    ${sourceLinkRows}
  </div>`;
  const DialogV2 = foundry?.applications?.api?.DialogV2;
  if (!DialogV2?.wait) return notifyFallback(content);
  await DialogV2.wait({
    window: { title: t("NDI.Inspector.Title") },
    content,
    buttons: [{ action: "close", label: t("NDI.Placement.Close"), default: true }],
  });
}

async function openCombatantControls(combatantId) {
  if (!game.user.isGM) return;
  const combat = getCombat();
  const combatant = getCombatant(combat, combatantId);
  const projection = getCombatantControlsProjection(combat, combatantId);
  if (!combatant || !projection) return;
  const actionButton = (action, label, enabled, title = label, extra = "") =>
    `<button type="button" data-combatant-control="${action}" ${extra} ${enabled ? "" : "disabled aria-disabled=\"true\""} title="${escapeHTML(title)}">${escapeHTML(label)}</button>`;
  const optionFor = (phase) => projection.placement.currentRoundOptions.find((option) => option.phase === phase);
  const placementButton = (phase, label, contextAllowed = true) => {
    const option = optionFor(phase);
    const allowed = Boolean(option?.allowed && contextAllowed);
    const title = allowed ? label : placementReasonText(option?.reason ?? "pending-unsafe");
    return actionButton("placement", label, allowed, title, `data-placement-phase="${phase}"`);
  };
  const life = projection.actions;
  const content = `<div class="ndi-combatant-controls">
    <p><strong>${escapeHTML(combatantName(combatant))}</strong></p>
    <section><h3>${escapeHTML(t("NDI.Controls.TurnLifecycle"))}</h3><div class="ndi-control-grid">
      ${actionButton("process-start", t("NDI.Controls.ProcessStart"), life.processStart, t("NDI.Controls.ProcessStartHint"))}
      ${actionButton("retry-start", t("NDI.Controls.RetryStart"), life.retryStart, life.retryStart ? t("NDI.Controls.RetrySafeHint") : t("NDI.Controls.RetryUnsafeHint"))}
      ${actionButton("end-turn", t("NDI.Control.EndTurn"), life.endTurn, t("NDI.Controls.EndTurnHint"))}
      ${actionButton("retry-end", t("NDI.Controls.RetryEnd"), life.retryEnd, life.retryEnd ? t("NDI.Controls.RetrySafeHint") : t("NDI.Controls.RetryUnsafeHint"))}
      ${actionButton("reopen", t("NDI.Control.ReopenTurn"), life.reopen, t("NDI.Controls.ReopenWarning"))}
    </div></section>
    <section><h3>${escapeHTML(t("NDI.Controls.Administrative"))}</h3><div class="ndi-control-grid">
      ${actionButton("mark-complete", t("NDI.Control.MarkComplete"), life.markComplete, t("NDI.Controls.MarkCompleteHint"))}
      ${actionButton("mark-skipped", t("NDI.Control.MarkSkipped"), life.markSkipped, t("NDI.Controls.MarkSkippedHint"))}
      ${actionButton("mark-review", t("NDI.Controls.MarkReview"), life.markReview, t("NDI.Controls.MarkReviewHint"))}
    </div></section>
    <section><h3>${escapeHTML(t("NDI.Controls.PhaseInitiative"))}</h3><div class="ndi-control-grid">
      ${placementButton(PLACEMENTS.VANGUARD, t("NDI.Controls.MoveVanguard"))}
      ${placementButton(PLACEMENTS.ENEMY, t("NDI.Controls.MoveEnemy"))}
      ${placementButton(PLACEMENTS.REARGUARD, t("NDI.Controls.MoveRearguard"))}
      ${placementButton(PLACEMENTS.PENDING, t("NDI.Controls.ResetAwaiting"), life.resetAwaiting)}
      ${actionButton("edit-initiative", t("NDI.Controls.EditInitiative"), true)}
    </div></section>
    <section><h3>${escapeHTML(t("NDI.Controls.Diagnostics"))}</h3><div class="ndi-control-grid">
      ${actionButton("inspect", t("NDI.Controls.InspectLifecycle"), true)}
    </div></section>
  </div>`;
  const DialogV2 = foundry?.applications?.api?.DialogV2;
  if (!DialogV2?.wait) return notifyFallback(content);
  await DialogV2.wait({
    window: { title: t("NDI.Controls.Title") },
    content,
    buttons: [{ action: "close", label: t("NDI.Placement.Close"), default: true }],
    render: (_event, dialog) => {
      const root = dialog?.element ?? dialog;
      root?.querySelectorAll?.("[data-combatant-control]")?.forEach((button) => {
        button.addEventListener("click", async (event) => {
          event.preventDefault();
          if (button.disabled) return;
          const action = button.dataset.combatantControl;
          if (action === "inspect") {
            dialog.close?.();
            await openLifecycleInspector(combatantId);
            return;
          }
          if (action === "edit-initiative") {
            dialog.close?.();
            await openPlacementEditor(combatantId);
            return;
          }
          if (action === "reopen" && !await confirmNelTempoAction({ title: t("NDI.Control.ReopenTurn"), content: t("NDI.Controls.ReopenWarning"), diagnostic: "reopen-turn" })) return;
          if (action === "retry-end" && !await confirmNelTempoAction({ title: t("NDI.Controls.RetryEnd"), content: t("NDI.Controls.RetrySafeHint"), diagnostic: "retry-end" })) return;
          if (action === "mark-complete" && !await confirmNelTempoAction({ title: t("NDI.Control.MarkComplete"), content: t("NDI.Controls.MarkCompleteHint"), diagnostic: "mark-complete" })) return;
          if (action === "mark-skipped" && !await confirmNelTempoAction({ title: t("NDI.Control.MarkSkipped"), content: t("NDI.Controls.MarkSkippedHint"), diagnostic: "mark-skipped" })) return;
          dialog.close?.();
          const requests = {
            "process-start": REQUESTS.START_TURN_NOW,
            "retry-start": REQUESTS.RETRY_COMBATANT_START,
            "end-turn": REQUESTS.END_TURN,
            "retry-end": REQUESTS.RETRY_COMBATANT_END,
            reopen: REQUESTS.REOPEN_TURN,
            "mark-complete": REQUESTS.MARK_TURN_COMPLETE,
            "mark-skipped": REQUESTS.MARK_TURN_SKIPPED,
            "mark-review": REQUESTS.MARK_LIFECYCLE_REVIEW,
          };
          if (action === "placement") {
            await requestAction(REQUESTS.PLACEMENT_APPLY, {
              combatantId,
              targetPhase: button.dataset.placementPhase,
              mode: PLACEMENT_MODES.CURRENT_ROUND,
              expectedRevision: projection.placement.revision,
            });
            return;
          }
          const type = requests[action];
          if (type) await requestAction(type, {
            combatantId,
            timingOverrideConfirmed: action === "reopen" && life.reopenRequiresTimingOverride,
          });
        });
      });
    },
  });
}

async function openPlacementEditor(combatantId) {
  if (!game.user.isGM) return;
  const combat = getCombat();
  const projection = getPlacementEditorProjection(combat, combatantId);
  const combatant = getCombatant(combat, combatantId);
  if (!projection || !combatant) return;

  const currentButtons = projection.currentRoundOptions
    .map((opt) => {
      const label = placementPhaseLabel(opt.phase);
      const title = opt.allowed ? label : placementReasonText(opt.reason);
      return `<button type="button" data-placement-mode="current-round" data-placement-phase="${opt.phase}" ${opt.allowed ? "" : "disabled"} title="${escapeHTML(title)}">${escapeHTML(label)}</button>`;
    })
    .join("");
  const nextButtons = projection.nextRoundOptions
    .map((opt) => {
      const label = placementPhaseLabel(opt.phase);
      return `<button type="button" data-placement-mode="next-round" data-placement-phase="${opt.phase}" title="${escapeHTML(t("NDI.Placement.QueueForNextRound"))}">${escapeHTML(label)}</button>`;
    })
    .join("");
  const cancelQueue = projection.queued
    ? `<button type="button" data-placement-cancel="1">${escapeHTML(t("NDI.Placement.CancelQueued"))}</button>`
    : "";
  const queuedLine = projection.queued
    ? `<p><strong>${escapeHTML(t("NDI.Placement.Queued"))}:</strong> ${escapeHTML(placementPhaseLabel(projection.queued.targetPhase))} (${escapeHTML(t("NDI.Placement.EffectiveRound", { round: projection.queued.effectiveRound }))})</p>`
    : "";

  const content = `
    <div class="ndi-placement-editor">
      <p><strong>${escapeHTML(combatantName(combatant))}</strong></p>
      <p>${escapeHTML(t("NDI.Placement.CurrentRound"))}: ${escapeHTML(String(projection.round))} · ${escapeHTML(phaseLabel(projection.phase))}</p>
      <p>${escapeHTML(t("NDI.Placement.CurrentPlacement"))}: ${escapeHTML(placementPhaseLabel(projection.sourcePhase))}</p>
      <p>${escapeHTML(t("NDI.Placement.Started"))}: ${projection.started ? "✓" : "—"} · ${escapeHTML(t("NDI.Control.Ended"))}: ${projection.ended ? "✓" : "—"}</p>
      ${queuedLine}
      <div class="ndi-placement-section"><h3>${escapeHTML(t("NDI.Placement.CurrentRound"))}</h3><div class="ndi-placement-buttons">${currentButtons}</div></div>
      <div class="ndi-placement-section"><h3>${escapeHTML(t("NDI.Placement.NextRound"))}</h3><div class="ndi-placement-buttons">${nextButtons}</div></div>
      <div class="ndi-placement-buttons">${cancelQueue}</div>
    </div>
  `;

  const DialogV2 = foundry?.applications?.api?.DialogV2;
  if (!DialogV2?.wait) {
    notifyFallback(content);
    return;
  }

  await DialogV2.wait({
    window: { title: t("NDI.Placement.Edit") },
    content,
    buttons: [
      {
        action: "close",
        label: t("NDI.Placement.Close"),
        default: true,
      },
    ],
    render: (_event, dialog) => {
      const root = dialog?.element ?? dialog;
      root?.querySelectorAll?.("[data-placement-phase]")?.forEach((button) => {
        button.addEventListener("click", async (event) => {
          event.preventDefault();
          if (button.disabled) return;
          const mode = button.dataset.placementMode;
          const phase = button.dataset.placementPhase;
          let replace = false;
          if (mode === PLACEMENT_MODES.NEXT_ROUND && projection.queued) {
            replace = await confirmNelTempoAction({
              title: t("NDI.Placement.ReplaceQueued"),
              content: t("NDI.Placement.ReplaceQueuedConfirm"),
              diagnostic: "replace-placement",
            });
            if (!replace) return;
          }
          dialog.close?.();
          await requestAction(
            mode === PLACEMENT_MODES.NEXT_ROUND ? REQUESTS.PLACEMENT_QUEUE : REQUESTS.PLACEMENT_APPLY,
            {
              combatantId,
              targetPhase: phase,
              mode,
              replace,
              expectedRevision: projection.revision,
            },
          );
        });
      });
      root?.querySelector?.("[data-placement-cancel]")?.addEventListener("click", async (event) => {
        event.preventDefault();
        dialog.close?.();
        await requestAction(REQUESTS.PLACEMENT_CANCEL_QUEUE, { combatantId });
      });
    },
  });
}

function notifyFallback(html) {
  // Extremely degraded environments without DialogV2 — surface a notice only.
  ui?.notifications?.warn?.(t("NDI.Placement.DialogUnavailable"));
  void html;
}

function bindDockEvents(root, combat, state) {
  // Listeners are bound once per root and read these bindings, so a root that
  // is patched in place only needs its combat/state refreshed.
  if (root.__ndiSetContext) {
    root.__ndiSetContext(combat, state);
    return;
  }
  root.__ndiSetContext = (nextCombat, nextState) => {
    combat = nextCombat;
    state = nextState;
  };
  bindPortraitFallback(root);

  const setPortraitTokenHover = (combatantId, hovered) => {
    const combatant = getCombatant(combat, combatantId);
    const token = combatant?.token?.object ?? canvas?.tokens?.get?.(combatant?.tokenId);
    if (!token || token.destroyed) return;
    token.hover = hovered;
    token.renderFlags?.set?.({ refreshState: true, refreshBorder: true });
    token.refresh?.();
  };

  const closeOverflowMenus = () => {
    root.querySelectorAll(".ndi-overflow-menu").forEach((menu) => {
      menu.hidden = true;
    });
    root.querySelectorAll(".ndi-overflow-toggle").forEach((btn) => {
      btn.setAttribute("aria-expanded", "false");
    });
    if (overflowMenuCloser) {
      document.removeEventListener("pointerdown", overflowMenuCloser, true);
      document.removeEventListener("keydown", overflowMenuCloser, true);
      overflowMenuCloser = null;
    }
  };

  const openOverflowMenu = (toggle) => {
    closeOverflowMenus();
    const menu = toggle.parentElement?.querySelector(".ndi-overflow-menu");
    if (!menu) return;
    menu.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    overflowMenuCloser = (event) => {
      if (event.type === "keydown" && event.key !== "Escape") return;
      if (event.type === "pointerdown" && toggle.parentElement?.contains(event.target)) return;
      closeOverflowMenus();
    };
    document.addEventListener("pointerdown", overflowMenuCloser, true);
    document.addEventListener("keydown", overflowMenuCloser, true);
  };

  root.addEventListener("pointerover", (event) => {
    const portrait = event.target.closest(PORTRAIT_CARD_SELECTOR);
    if (!portrait || portrait.contains(event.relatedTarget)) return;
    setPortraitTokenHover(portrait.dataset.combatantId, true);
  });

  root.addEventListener("pointerout", (event) => {
    const portrait = event.target.closest(PORTRAIT_CARD_SELECTOR);
    if (!portrait || portrait.contains(event.relatedTarget)) return;
    setPortraitTokenHover(portrait.dataset.combatantId, false);
  });

  // Double-click a portrait to bring the camera to its token.
  root.addEventListener("dblclick", (event) => {
    if (event.target.closest("button:not(.ndi-portrait-main):not(.ndi-side-card-main), input, select")) return;
    const portrait = event.target.closest(PORTRAIT_CARD_SELECTOR);
    if (!portrait) return;
    event.preventDefault();
    event.stopPropagation();
    void panToCombatant(combat, portrait.dataset.combatantId);
  });

  root.addEventListener("contextmenu", (event) => {
    const portrait = event.target.closest(PORTRAIT_CARD_SELECTOR);
    if (!portrait) return;
    if (!game.user.isGM) return;
    const combatantId = portrait.dataset.combatantId;
    if (!combatantId || !getCombatant(combat, combatantId)) return;
    event.preventDefault();
    event.stopPropagation();
    void openCombatantControls(combatantId);
  });

  root.addEventListener("click", async (event) => {
    const target = event.target.closest("[data-action]");
    if (!target) return;
    const action = target.dataset.action;
    const combatantId = target.dataset.combatantId;

    if (action !== "toggle-overflow") closeOverflowMenus();

    switch (action) {
      case "toggle-overflow": {
        event.stopPropagation();
        const menu = target.parentElement?.querySelector(".ndi-overflow-menu");
        if (!menu) break;
        if (menu.hidden) openOverflowMenu(target);
        else closeOverflowMenus();
        break;
      }
      case "activate-portrait": {
        // Local token navigation first — never gated on claim eligibility.
        await activateCombatantPortrait(combat, combatantId);
        // Preserve free-order claim when the combatant may currently act.
        const claimCombatant = getCombatant(combat, combatantId);
        if (claimCombatant && canUserClaim(claimCombatant, state) && state.phase !== PHASES.INITIATIVE) {
          await requestAction(REQUESTS.CLAIM, { combatantId });
        }
        break;
      }
      case "edit-countdown":
        event.stopPropagation();
        if (game.user.isGM) await openCountdownEditor(state);
        break;
      case "claim":
        if (!target.disabled && state.phase !== PHASES.INITIATIVE) await requestAction(REQUESTS.CLAIM, { combatantId });
        break;
      case "roll":
        await openInitiativePrompt(combatantId);
        break;
      case "prompt":
        await requestAction(REQUESTS.PROMPT);
        break;
      case "apply-phase":
      case "advance-phase": {
        const phase = nextPhase(state.phase);
        // Read the world setting live — do not cache from init/render.
        const guard = shouldGuardIncompletePhase();
        if (
          game.user.isGM &&
          guard &&
          isLifecyclePhase(state.phase) &&
          state.lifecycle &&
          !phaseAdvanceReady(state.lifecycle, {
            combatantIds: displayCombatantIds(combat),
          })
        ) {
          const choice = await incompletePhaseGuardDialog(combat, state);
          if (choice === "return" || choice == null) break;
          if (choice === "process") {
            await requestAction(REQUESTS.PROCESS_END_REMAINING);
            break;
          }
          if (choice === "skip") {
            await requestAction(REQUESTS.FORCE_ADVANCE);
            break;
          }
        }
        // Guard off or phase ready: SET_PHASE advances (controller skips pending when unguarded).
        await requestAction(REQUESTS.SET_PHASE, { phase });
        break;
      }
      case "force-advance": {
        const progress = state.lifecycle
          ? lifecycleProgress(state.lifecycle, { combatantIds: displayCombatantIds(combat) })
          : { remaining: [] };
        const ok = await confirmNelTempoAction({
          title: t("NDI.Control.ForceAdvance"),
          content: t("NDI.Lifecycle.ForceAdvanceConfirm", { count: progress.remaining?.length ?? 0 }),
          diagnostic: "force-advance",
        });
        if (ok) await requestAction(REQUESTS.FORCE_ADVANCE);
        break;
      }
      case "end-remaining": {
        const ok = await confirmNelTempoAction({
          title: t("NDI.Control.EndRemaining"),
          content: t("NDI.Lifecycle.EndRemainingConfirm"),
          diagnostic: "end-remaining",
        });
        if (ok) await requestAction(REQUESTS.END_REMAINING);
        break;
      }
      case "retry-failed-start": {
        const ok = await confirmNelTempoAction({ title: t("NDI.Control.RetryFailedStart"), content: t("NDI.Controls.RetrySafeHint"), diagnostic: "retry-failed-start" });
        if (ok) await requestAction(REQUESTS.RETRY_FAILED_START);
        break;
      }
      case "skip-failed-start": {
        const ok = await confirmNelTempoAction({ title: t("NDI.Control.SkipFailedStart"), content: t("NDI.Controls.MarkSkippedHint"), diagnostic: "skip-failed-start" });
        if (ok) await requestAction(REQUESTS.SKIP_FAILED_START);
        break;
      }
      case "retry-failed-end": {
        const ok = await confirmNelTempoAction({ title: t("NDI.Control.RetryFailedEnd"), content: t("NDI.Controls.RetrySafeHint"), diagnostic: "retry-failed-end" });
        if (ok) await requestAction(REQUESTS.RETRY_FAILED_END);
        break;
      }
      case "skip-failed-end": {
        const ok = await confirmNelTempoAction({ title: t("NDI.Control.SkipFailedEnd"), content: t("NDI.Controls.MarkSkippedHint"), diagnostic: "skip-failed-end" });
        if (ok) await requestAction(REQUESTS.SKIP_FAILED_END);
        break;
      }
      case "move-active-rearguard":
        await requestAction(REQUESTS.MOVE_REARGUARD, {
          combatantId: state.activeCombatantId,
          expectedRound: state.round,
          expectedPhaseInstanceId: state.lifecycle?.phaseInstanceId,
        });
        break;
      case "delay":
        if (target.disabled) break;
        event.stopPropagation();
        await requestAction(REQUESTS.DELAY, {
          combatantId,
          expectedRound: state.round,
          expectedPhaseInstanceId: state.lifecycle?.phaseInstanceId,
        });
        break;
      case "end-turn":
        if (target.disabled) break;
        event.stopPropagation();
        await requestAction(REQUESTS.END_TURN, { combatantId });
        break;
      case "reopen-turn":
        event.stopPropagation();
        if (await confirmNelTempoAction({ title: t("NDI.Control.ReopenTurn"), content: t("NDI.Controls.ReopenWarning"), diagnostic: "reopen-turn" })) {
          await requestAction(REQUESTS.REOPEN_TURN, { combatantId });
        }
        break;
      case "timing-allow-delay": {
        event.stopPropagation();
        const ok = await confirmNelTempoAction({ title: t("NDI.Timing.AllowDelayOnce"), content: t("NDI.Timing.AllowDelayConfirm"), diagnostic: "allow-delay-once" });
        if (ok) await requestAction(REQUESTS.TIMING_ALLOW_DELAY_ONCE, { combatantId, confirmed: true });
        break;
      }
      case "timing-move-rearguard":
        event.stopPropagation();
        await requestAction(REQUESTS.TIMING_MOVE_REARGUARD, {
          combatantId,
          gmMove: true,
          expectedRound: state.round,
          expectedPhaseInstanceId: state.lifecycle?.phaseInstanceId,
        });
        break;
      case "timing-resolve-priority": {
        event.stopPropagation();
        const ok = await confirmNelTempoAction({ title: t("NDI.Timing.ResolvePriority"), content: t("NDI.Timing.ResolvePriorityConfirm"), diagnostic: "resolve-priority" });
        if (ok) await requestAction(REQUESTS.TIMING_RESOLVE_PRIORITY, { combatantId, confirmed: true });
        break;
      }
      case "timing-skip-priority": {
        event.stopPropagation();
        const ok = await confirmNelTempoAction({ title: t("NDI.Timing.SkipPriority"), content: t("NDI.Timing.SkipPriorityConfirm"), diagnostic: "skip-priority" });
        if (ok) await requestAction(REQUESTS.TIMING_SKIP_PRIORITY, { combatantId, confirmed: true });
        break;
      }
      case "timing-reopen-confused": {
        event.stopPropagation();
        const ok = await confirmNelTempoAction({ title: t("NDI.Timing.ReopenConfusedTurn"), content: t("NDI.Timing.ReopenConfusedConfirm"), diagnostic: "reopen-confused" });
        if (ok) await requestAction(REQUESTS.TIMING_REOPEN_CONFUSED, { combatantId, confirmed: true });
        break;
      }
      case "timing-resume-once":
        event.stopPropagation();
        await requestAction(REQUESTS.TIMING_RESUME_CURRENT_ONCE, { combatantId });
        break;
      case "timing-clear-override":
        event.stopPropagation();
        await requestAction(REQUESTS.TIMING_CLEAR_OVERRIDE, { combatantId });
        break;
      case "edit-placement":
        event.stopPropagation();
        await openPlacementEditor(combatantId);
        break;
      case "toggle-acted":
        event.stopPropagation();
        await requestAction(REQUESTS.MARK_ACTED, {
          combatantId,
          acted: !isTurnFinished(state, combatantId),
        });
        break;
      case "undo":
        await requestAction(REQUESTS.UNDO);
        break;
      case "end-combat":
        if (await confirmEndCombat()) {
          await requestAction(REQUESTS.END_COMBAT);
          // Local teardown even if hook ordering races with queued renders.
          removeUI();
        }
        break;
      default:
        break;
    }
  });

  // Delegated: the DC / skill controls may be patched in after binding.
  root.addEventListener("change", (event) => {
    const field = event.target;
    if (field?.matches?.('[data-action="dc"]')) void requestAction(REQUESTS.SET_DC, { dc: field.value });
    else if (field?.matches?.('[data-action="suggested-skill"]')) void requestAction(REQUESTS.SET_SKILL, { skill: field.value });
  });
}

/**
 * Persistent dock/launcher mount on document.body.
 * Stacking is owned by CSS --ndi-interface-z (below Foundry --z-index-window).
 * Do not set inline z-index or reorder Foundry application windows.
 */
function mountInterfaceElement(element) {
  document.body.append(element);
}

function createLauncher() {
  if (!game.user.isGM) return;
  const existing = document.getElementById(LAUNCHER_ID);
  if (existing) return;
  const combat = getCombat();
  const hasSelectedTokens = Boolean(canvas?.tokens?.controlled?.length);
  if (!combat && !hasSelectedTokens) return;
  const button = document.createElement("button");
  button.id = LAUNCHER_ID;
  button.type = "button";
  button.innerHTML = `<i class="fa-solid fa-bolt"></i> ${escapeHTML(t("NDI.Title"))}`;
  button.addEventListener("click", () => void beginNelTempoWithOptionalCountdown());
  mountInterfaceElement(button);
}

/**
 * Optional countdown fields before starting NelTempo.
 */
export async function beginNelTempoWithOptionalCountdown() {
  if (!game.user.isGM) return;
  const DialogV2 = foundry?.applications?.api?.DialogV2;
  if (!DialogV2?.wait) {
    await requestAction(REQUESTS.START, {});
    return;
  }

  const result = await DialogV2.wait({
    window: { title: t("NDI.Title") },
    content: `<form class="ndi-countdown-form">
      <p>${escapeHTML(t("NDI.Countdown.StartHint"))}</p>
      <label>${escapeHTML(t("NDI.Countdown.Label"))}
        <input type="text" name="countdownLabel" maxlength="80" placeholder="${escapeHTML(t("NDI.Countdown.LabelPlaceholder"))}">
      </label>
      <label>${escapeHTML(t("NDI.Countdown.Rounds"))}
        <input type="number" name="countdownRounds" min="1" max="99" step="1" placeholder="3">
      </label>
    </form>`,
    buttons: [
      {
        action: "start",
        label: t("NDI.Control.Start"),
        default: true,
        callback: (_event, button) => readNamedFormFields(button, ["countdownLabel", "countdownRounds"]),
      },
      { action: "cancel", label: t("NDI.Placement.Close") },
    ],
  });

  if (!result || result === "cancel") return;
  await requestAction(REQUESTS.START, {
    countdownLabel: result.countdownLabel,
    countdownRounds: result.countdownRounds,
  });
}

function readNamedFormFields(button, names) {
  const el = button?.element ?? button;
  const form =
    button?.form ??
    el?.closest?.("form") ??
    el?.closest?.(".application")?.querySelector?.("form.ndi-countdown-form") ??
    document.querySelector("form.ndi-countdown-form");
  const out = {};
  for (const name of names) out[name] = "";
  if (!form) return out;
  const data = new FormData(form);
  for (const name of names) out[name] = String(data.get(name) ?? "");
  return out;
}

async function openCountdownEditor(state) {
  if (!game.user.isGM) return;
  const existing = sanitizeCountdown(state.countdown);
  const display = formatCountdownDisplay(existing, state.round);
  const DialogV2 = foundry?.applications?.api?.DialogV2;
  if (!DialogV2?.wait) return;

  const result = await DialogV2.wait({
    window: { title: t("NDI.Countdown.Edit") },
    content: `<form class="ndi-countdown-form">
      <label>${escapeHTML(t("NDI.Countdown.Label"))}
        <input type="text" name="label" maxlength="80" value="${escapeHTML(existing?.label ?? "")}" placeholder="${escapeHTML(t("NDI.Countdown.LabelPlaceholder"))}">
      </label>
      <label>${escapeHTML(t("NDI.Countdown.RoundsFromNow"))}
        <input type="number" name="rounds" min="1" max="99" step="1" value="${display && !display.isNow ? display.remaining : 3}">
      </label>
    </form>`,
    buttons: [
      {
        action: "save",
        label: t("NDI.Countdown.Save"),
        default: true,
        callback: (_event, button) => readNamedFormFields(button, ["label", "rounds"]),
      },
      {
        action: "clear",
        label: t("NDI.Countdown.Clear"),
      },
      { action: "cancel", label: t("NDI.Placement.Close") },
    ],
  });

  if (!result || result === "cancel") return;
  if (result === "clear") {
    await requestAction(REQUESTS.COUNTDOWN_CLEAR, {});
    return;
  }
  await requestAction(REQUESTS.COUNTDOWN_SET, {
    label: result.label,
    rounds: result.rounds,
  });
}

/* -------------------------------------------- */
/*  Side bar layout (vertical cutaway portraits) */
/* -------------------------------------------- */

const SIDEBAR_LANES = Object.freeze([
  { lane: PHASES.VANGUARD, icon: "fa-forward", key: "NDI.Phase.Vanguard" },
  { lane: PHASES.ENEMY, icon: "fa-skull", key: "NDI.Phase.Enemy" },
  { lane: PHASES.REARGUARD, icon: "fa-shield", key: "NDI.Phase.Rearguard" },
]);

export function currentDockLayout() {
  try {
    return game.settings.get(MODULE_ID, SETTINGS.DOCK_LAYOUT) === DOCK_LAYOUTS.SIDEBAR
      ? DOCK_LAYOUTS.SIDEBAR
      : DOCK_LAYOUTS.CAROUSEL;
  } catch (_error) {
    return DOCK_LAYOUTS.CAROUSEL;
  }
}

/** Group every available combatant by its current-round lane. Awaiting party members are omitted. */
function sidebarLaneGroups(combat, state) {
  const groups = { [PHASES.VANGUARD]: [], [PHASES.ENEMY]: [], [PHASES.REARGUARD]: [] };
  const order = new Map();
  let index = 0;
  for (const combatant of visibleCombatants(combat)) {
    order.set(combatant.id, index++);
    if (isUnavailable(combatant)) continue;
    const lane = combatantPhase(state, combatant.id, combatantSide(combatant));
    // Unrolled party in an acting phase is placed in Rearguard by the GM's
    // client; show them there meanwhile rather than nowhere.
    const shown = lane === PLACEMENTS.PENDING && state.phase !== PHASES.INITIATIVE ? PHASES.REARGUARD : lane;
    groups[shown]?.push(combatant);
  }
  const byResult = (a, b) => {
    const ta = Number(resultForCurrentRound(state, a.id)?.total);
    const tb = Number(resultForCurrentRound(state, b.id)?.total);
    const va = Number.isFinite(ta) ? ta : -Infinity;
    const vb = Number.isFinite(tb) ? tb : -Infinity;
    if (va !== vb) return vb - va;
    return order.get(a.id) - order.get(b.id);
  };
  groups[PHASES.VANGUARD].sort(byResult);
  groups[PHASES.REARGUARD].sort(byResult);
  return groups;
}

/**
 * Slide position of a side-bar card:
 * rest   — tucked against the rail
 * out    — its phase is acting and its turn is still open (about halfway out)
 * active — the claimed/acting combatant (fully out, highlighted)
 * done   — its phase is acting but its turn has ended (tucked back, dimmed)
 */
function sidebarSlideFor(combatant, lane, state) {
  if (state.phase !== lane || !isLifecyclePhase(state.phase)) return "rest";
  if (state.activeCombatantId === combatant.id && !isTurnFinished(state, combatant.id)) return "active";
  if (isTurnFinished(state, combatant.id)) return "done";
  return "out";
}

function sidebarIconButton({ action, icon, label, combatantId = null, classes = "", disabled = false }) {
  const idAttr = combatantId ? ` data-combatant-id="${escapeHTML(combatantId)}"` : "";
  const disabledAttr = disabled ? ' disabled aria-disabled="true"' : "";
  return `<button type="button" class="ndi-side-icon ${classes}" data-action="${action}"${idAttr} title="${escapeHTML(label)}" aria-label="${escapeHTML(label)}"${disabledAttr}>
    <i class="fa-solid ${icon}" aria-hidden="true"></i>
  </button>`;
}

function sidebarCardActionsHTML(combatant, state) {
  const buttons = [];
  const owner = game.user.isGM || userCanOwnCombatant(game.user, combatant);
  const life = state.lifecycle ? getCombatantLifecycleStatus(state.lifecycle, combatant.id) : null;
  const finished = Boolean(life?.resolvedForAdvancement || life?.legacyEndedPending);
  const inRoster = isLifecyclePhase(state.phase) && state.lifecycle?.roster?.includes(combatant.id);

  if (inRoster) {
    if (canUserEndTurn(combatant, state)) {
      buttons.push(sidebarIconButton({ action: "end-turn", icon: "fa-check", label: t("NDI.Control.EndTurn"), combatantId: combatant.id, classes: "is-primary" }));
    } else if (!finished && canEndTurn(state.lifecycle, combatant.id) && owner) {
      const why = endTurnDisabledReason(combatant, state);
      if (why) buttons.push(sidebarIconButton({ action: "end-turn", icon: "fa-check", label: why, combatantId: combatant.id, disabled: true }));
    } else if (canUserReopen(combatant, state)) {
      buttons.push(sidebarIconButton({ action: "reopen-turn", icon: "fa-rotate-left", label: t("NDI.Control.ReopenTurn"), combatantId: combatant.id }));
    } else if (game.user.isGM && (life?.turnComplete || life?.turnSkipped)) {
      const reopenEval = evaluateReopenEligibility(state.lifecycle, combatant.id, { isGM: true, enforce: isTimingEnforced() });
      if (reopenEval.requiresOverride) {
        buttons.push(sidebarIconButton({ action: "timing-reopen-confused", icon: "fa-rotate-left", label: t("NDI.Timing.ReopenConfusedTurn"), combatantId: combatant.id }));
      }
    }
  }

  if (state.phase === PHASES.VANGUARD && inRoster && !finished && owner && lifecycleIsOpen(state)) {
    const delayOk = delayEligibilityFor(combatant, state).allowed;
    buttons.push(sidebarIconButton({ action: "delay", icon: "fa-arrow-down", label: delayTooltip(combatant, state), combatantId: combatant.id, disabled: !delayOk }));
  }

  if (game.user.isGM) {
    buttons.push(sidebarIconButton({ action: "edit-placement", icon: "fa-pen-to-square", label: t("NDI.Placement.Edit"), combatantId: combatant.id }));
  }

  const gmTiming = game.user.isGM && lifecycleIsOpen(state) && isLifecyclePhase(state.phase)
    ? gmTimingMenuHTML(combatant, state)
    : "";
  return `${buttons.join("")}${gmTiming}`;
}

function sidebarCardHTML(combatant, lane, state, previousSlides) {
  const slide = sidebarSlideFor(combatant, lane, state);
  const previous = previousSlides?.get(combatant.id) ?? "enter";
  const result = resultForCurrentRound(state, combatant.id);
  const life = state.lifecycle ? getCombatantLifecycleStatus(state.lifecycle, combatant.id) : null;
  const name = combatantName(combatant);
  const status = statusFor(combatant, state);
  const tip = `${name} · ${status}\n${game.user.isGM ? t("NDI.Portrait.ActivateAndEditTip") : t("NDI.Portrait.ActivateToken")}`;

  const resultBadge = result && Number.isFinite(Number(result.total))
    ? `<span class="ndi-side-result">${result.total}</span>`
    : "";
  const endedBadge = life?.turnComplete || life?.turnSkipped
    ? `<span class="ndi-side-ended" aria-hidden="true"><i class="fa-solid fa-check"></i></span>`
    : "";
  const badgeKey = timingBadgeFor(state.lifecycle, combatant.id, { enforce: isTimingEnforced() });
  const badgeText = isPortraitOverlayBadge(badgeKey) ? timingBadgeLabel(badgeKey) : null;
  const timingBadge = badgeText
    ? `<span class="ndi-side-flag ${portraitOverlayBadgeClass(badgeKey)}" title="${escapeHTML(badgeText)}"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i></span>`
    : "";
  const delayedFlag = state.delayed?.[combatant.id]
    ? `<span class="ndi-side-flag is-delayed-flag" title="${escapeHTML(t("NDI.Lifecycle.Status.Delayed"))}"><i class="fa-solid fa-hourglass-half" aria-hidden="true"></i></span>`
    : "";

  const activationRecord = state.activationTiming?.records?.[combatant.id];
  const activeSince = Number(activationRecord?.activeSince);
  const activationTimer = activationTimerPresentationEnabled() && activationRecord?.activeSince != null && Number.isFinite(activeSince) && activeSince >= 0
    ? (() => {
        const duration = activationDurationMs(activationRecord);
        return `<span class="ndi-activation-timer ndi-side-timer" role="timer" aria-live="off" aria-label="${escapeHTML(formatActivationDurationAria(duration))}" data-total-ms="${Number(activationRecord.totalMs) || 0}" data-active-since="${activeSince}">${escapeHTML(formatActivationDuration(duration))}</span>`;
      })()
    : "";

  const actions = sidebarCardActionsHTML(combatant, state);
  const pinned = slide === "active" || (!game.user.isGM && canUserEndTurn(combatant, state));
  const classes = [
    portraitClasses(combatant, state, "ndi-side-card"),
    `is-lane-${lane}`,
    pinned ? "is-actions-pinned" : "",
  ].filter(Boolean).join(" ");

  return `<article class="${classes}" data-combatant-id="${combatant.id}" data-slide="${previous}" data-target-slide="${slide}">
    <button type="button" class="ndi-side-card-main" data-action="activate-portrait" data-combatant-id="${combatant.id}" title="${escapeHTML(tip)}" aria-label="${escapeHTML(`${name}: ${status}`)}">
      <span class="ndi-side-frame">
        <img src="${escapeHTML(portraitSrc(portraitFor(combatant)))}" alt="" draggable="false">
        <span class="ndi-side-name">${escapeHTML(name)}</span>
        ${resultBadge}
        ${endedBadge}
        <span class="ndi-side-flags">${delayedFlag}${timingBadge}</span>
        ${isLocallyControlledCombatant(combatant) ? `<span class="ndi-side-token" title="${escapeHTML(t("NDI.Portrait.TokenSelected"))}"><i class="fa-solid fa-crosshairs" aria-hidden="true"></i></span>` : ""}
      </span>
    </button>
    ${activationTimer}
    ${actions ? `<span class="ndi-side-actions">${actions}</span>` : ""}
  </article>`;
}

function sidebarSectionHTML({ lane, icon, key }, combatants, combat, state, previousSlides) {
  const acting = state.phase === lane;
  let progress = "";
  if (acting && state.lifecycle) {
    const p = lifecycleProgress(state.lifecycle, { combatantIds: displayCombatantIds(combat) });
    progress = `<span class="ndi-side-progress">${p.ended}/${p.total}</span>${phaseTimerHTML(state)}`;
  }
  const cards = combatants.length
    ? combatants.map((combatant) => sidebarCardHTML(combatant, lane, state, previousSlides)).join("")
    : `<span class="ndi-side-empty">${escapeHTML(t("NDI.Sidebar.Empty"))}</span>`;
  return `<section class="ndi-side-section is-${lane}-section${acting ? " is-acting" : ""}" data-lane="${lane}">
    <header class="ndi-side-header">
      <i class="fa-solid ${acting ? "fa-play" : icon}" aria-hidden="true"></i>
      <span>${escapeHTML(t(key))}</span>
      ${progress}
    </header>
    <div class="ndi-side-cards">${cards}</div>
  </section>`;
}

function sidebarPhaseButtonHTML(combat, state) {
  const lifecycle = state.lifecycle;
  const busy = lifecycleBusy(state);
  const label = `${t("NDI.Control.NextPhase")}: ${phaseLabel(nextPhase(state.phase))}`;
  if (isLifecyclePhase(state.phase) && lifecycle) {
    if (busy) return "";
    const progress = lifecycleProgress(lifecycle, { combatantIds: displayCombatantIds(combat) });
    const complete = lifecycle.status === LIFECYCLE_STATUS.COMPLETE || progress.complete;
    if (complete) return sidebarIconButton({ action: "advance-phase", icon: "fa-forward-step", label, classes: "is-primary" });
    // Incomplete: still offered — the guard dialog (when enabled) asks how to finish the phase.
    return sidebarIconButton({ action: "apply-phase", icon: "fa-forward-step", label });
  }
  return sidebarIconButton({ action: "apply-phase", icon: "fa-forward-step", label, classes: "is-primary" });
}

function sidebarCountdownHTML(state) {
  const display = formatCountdownDisplay(state.countdown, state.round);
  if (!display) {
    return game.user.isGM
      ? sidebarIconButton({ action: "edit-countdown", icon: "fa-hourglass-start", label: t("NDI.Countdown.Add"), classes: "is-subtle" })
      : "";
  }
  const label = escapeHTML(display.text);
  const count = display.isNow ? "!" : escapeHTML(String(display.remaining ?? ""));
  const inner = `<i class="fa-solid fa-hourglass-half" aria-hidden="true"></i><span class="ndi-side-count">${count}</span>`;
  const cls = `ndi-side-icon ndi-side-countdown${display.isNow ? " is-now" : ""}`;
  return game.user.isGM
    ? `<button type="button" class="${cls}" data-action="edit-countdown" title="${label}" aria-label="${escapeHTML(t("NDI.Countdown.Edit"))}: ${label}">${inner}</button>`
    : `<span class="${cls}" title="${label}" aria-label="${label}">${inner}</span>`;
}

function sidebarFooterHTML(combat, state) {
  const round = `<span class="ndi-side-round" title="${escapeHTML(`${t("NDI.Sidebar.Round", { round: state.round })} · ${phaseLabel(state.phase)}`)}">${state.round}</span>`;
  const countdown = sidebarCountdownHTML(state);
  // During Initiative the staging panel's bar owns the controls.
  if (state.phase === PHASES.INITIATIVE) {
    return `<footer class="ndi-side-footer">${round}${countdown}</footer>`;
  }

  const buttons = [];
  let busyPip = "";
  const lifecycleStatus = state.lifecycle?.status;
  if (lifecycleBusy(state)) {
    busyPip = `<span class="ndi-side-icon is-status" title="${escapeHTML(lifecycleStatus === LIFECYCLE_STATUS.ENDING ? t("NDI.Lifecycle.EndingPhase") : t("NDI.Lifecycle.StartingPhase"))}"><i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i></span>`;
  } else if (lifecycleStatus === LIFECYCLE_STATUS.ERROR || lifecycleStatus === LIFECYCLE_STATUS.INTERRUPTED) {
    busyPip = `<span class="ndi-side-icon is-status is-error" title="${escapeHTML(t("NDI.Lifecycle.Interrupted"))}"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i></span>`;
  }

  // End Turn / Delay for whoever this user can act for right now.
  let actor = null;
  if (game.user.isGM) {
    actor = getCombatant(combat, state.activeCombatantId);
  } else {
    const eligible = eligibleOwnedEndTurnCombatants(combat, state);
    actor = eligible.length === 1 ? eligible[0] : getCombatant(combat, state.activeCombatantId);
    if (actor && !userCanOwnCombatant(game.user, actor)) actor = null;
  }
  if (actor && !isTurnFinished(state, actor.id)) {
    if (canUserEndTurn(actor, state)) {
      buttons.push(sidebarIconButton({ action: "end-turn", icon: "fa-check", label: `${t("NDI.Control.EndTurn")}: ${combatantName(actor)}`, combatantId: actor.id, classes: "is-primary" }));
    }
    if (state.phase === PHASES.VANGUARD && lifecycleIsOpen(state)) {
      const delayOk = delayEligibilityFor(actor, state).allowed;
      buttons.push(sidebarIconButton({ action: "delay", icon: "fa-arrow-down", label: `${delayTooltip(actor, state)}: ${combatantName(actor)}`, combatantId: actor.id, disabled: !delayOk }));
    }
  }

  let overflow = "";
  if (game.user.isGM) {
    buttons.push(sidebarPhaseButtonHTML(combat, state));
    buttons.push(sidebarIconButton({ action: "undo", icon: "fa-rotate-left", label: t("NDI.Control.Undo") }));
    overflow = `<div class="ndi-overflow">
      <button type="button" class="ndi-side-icon ndi-overflow-toggle" data-action="toggle-overflow" title="${escapeHTML(t("NDI.Control.MoreActions"))}" aria-label="${escapeHTML(t("NDI.Control.MoreActions"))}" aria-haspopup="menu" aria-expanded="false">
        <i class="fa-solid fa-ellipsis" aria-hidden="true"></i>
      </button>
      <div class="ndi-overflow-menu" role="menu" hidden>${gmOverflowItemsHTML(combat, state)}</div>
    </div>`;
  }

  return `<footer class="ndi-side-footer">${round}${countdown}${busyPip}${buttons.join("")}${overflow}</footer>`;
}

/**
 * Side bar mode, Initiative phase: a compact roll panel styled like the side bar.
 * Vanguard/Rearguard zones are omitted — rolled combatants sort straight into the side bar.
 */
function sidebarStageCardHTML(combatant, state) {
  const name = combatantName(combatant);
  const status = statusFor(combatant, state);
  const ownerCanRoll = game.user.isGM || userCanOwnCombatant(game.user, combatant);
  const canRoll = ownerCanRoll && !isUnconscious(combatant);
  const tip = `${name} · ${status}\n${game.user.isGM ? t("NDI.Portrait.ActivateAndEditTip") : t("NDI.Portrait.ActivateToken")}`;
  const roll = canRoll
    ? sidebarIconButton({ action: "roll", icon: "fa-dice-d20", label: `${t("NDI.Control.Roll")}: ${name}`, combatantId: combatant.id, classes: "is-primary" })
    : "";
  const edit = game.user.isGM
    ? sidebarIconButton({ action: "edit-placement", icon: "fa-pen-to-square", label: t("NDI.Placement.Edit"), combatantId: combatant.id })
    : "";
  return `<article class="${portraitClasses(combatant, state, "ndi-side-card")} ndi-stage-card" data-combatant-id="${combatant.id}">
    <button type="button" class="ndi-side-card-main" data-action="activate-portrait" data-combatant-id="${combatant.id}" title="${escapeHTML(tip)}" aria-label="${escapeHTML(`${name}: ${status}`)}">
      <span class="ndi-side-frame">
        <img src="${escapeHTML(portraitSrc(portraitFor(combatant)))}" alt="" draggable="false">
        <span class="ndi-side-name">${escapeHTML(name)}</span>
      </span>
    </button>
    ${roll || edit ? `<span class="ndi-stage-card-actions">${roll}${edit}</span>` : ""}
  </article>`;
}

function sidebarInitiativeStageHTML(combat, combatants, state) {
  const awaiting = combatants.filter(
    (combatant) => combatantPhase(state, combatant.id, combatantSide(combatant)) === PLACEMENTS.PENDING,
  );
  const cards = awaiting.length
    ? awaiting.map((combatant) => sidebarStageCardHTML(combatant, state)).join("")
    : `<span class="ndi-side-empty">${escapeHTML(t("NDI.Sidebar.AllRolled"))}</span>`;

  let controls = "";
  if (game.user.isGM) {
    controls = `<div class="ndi-stage-controls">
      <label class="ndi-field" title="${escapeHTML(t("NDI.Sidebar.EnemyDC"))}">DC <input type="number" min="0" max="99" value="${state.enemyDC}" data-action="dc"></label>
      <label class="ndi-field" title="${escapeHTML(t("NDI.Sidebar.SuggestedSkill"))}"><i class="fa-solid fa-book-open" aria-hidden="true"></i>
        <select data-action="suggested-skill" aria-label="${escapeHTML(t("NDI.Sidebar.SuggestedSkill"))}">${skillOptionsHTML(state.suggestedSkill)}</select>
      </label>
      <span class="ndi-stage-divider" aria-hidden="true"></span>
      ${sidebarIconButton({ action: "prompt", icon: "fa-bullhorn", label: t("NDI.Control.PromptInitiative"), classes: "is-primary" })}
      ${sidebarIconButton({ action: "apply-phase", icon: "fa-forward-step", label: `${t("NDI.Control.NextPhase")}: ${phaseLabel(nextPhase(state.phase))}` })}
      ${sidebarIconButton({ action: "undo", icon: "fa-rotate-left", label: t("NDI.Control.Undo") })}
      ${sidebarIconButton({ action: "end-combat", icon: "fa-flag-checkered", label: t("NDI.Control.End"), classes: "is-danger" })}
    </div>`;
  }

  return `<div class="ndi-stage">
    <header class="ndi-side-header ndi-stage-header ndi-drag-handle" title="${escapeHTML(t("NDI.Sidebar.DragHint"))}">
      <i class="fa-solid fa-dice-d20" aria-hidden="true"></i>
      <span>${escapeHTML(t("NDI.Sidebar.AwaitingRoll"))}</span>
      <span class="ndi-side-progress">${escapeHTML(t("NDI.Sidebar.Round", { round: state.round }))} · ${escapeHTML(t("NDI.Dock.DC", { dc: state.enemyDC }))}</span>
    </header>
    <div class="ndi-stage-cards">${cards}</div>
    ${controls}
  </div>`;
}

function captureSidebarSnapshot() {
  const root = document.getElementById(SIDEBAR_ID);
  if (!root) return null;
  const slides = new Map();
  root.querySelectorAll(".ndi-side-card[data-combatant-id]").forEach((card) => {
    slides.set(card.dataset.combatantId, card.dataset.targetSlide ?? card.dataset.slide);
  });
  return { slides, scrollTop: root.querySelector(".ndi-side-sections")?.scrollTop ?? 0 };
}

function resetSidebarPosition(root) {
  root.style.top = "";
  root.style.transform = "";
  // Sit just right of Foundry's scene controls (layers + tools columns) when they exist.
  const controls = document.getElementById("scene-controls")?.getBoundingClientRect?.();
  root.style.left = controls && controls.right > 0 && controls.right < window.innerWidth / 3
    ? `${Math.round(controls.right + 10)}px`
    : "";
}

function sidebarDensity(groups) {
  const count = Object.values(groups).reduce((sum, list) => sum + list.length, 0);
  // Shrink cards gently once the column gets long so it fits without scrolling.
  return Math.max(0.62, Math.min(1, 10 / Math.max(count, 1)));
}

function sidebarInnerHTML(combat, state, groups, slides) {
  const sections = SIDEBAR_LANES
    .map((meta) => sidebarSectionHTML(meta, groups[meta.lane], combat, state, slides))
    .join("");
  return `<div class="ndi-side-grip ndi-drag-handle" title="${escapeHTML(t("NDI.Sidebar.DragHint"))}">
      <i class="fa-solid fa-grip-lines" aria-hidden="true"></i>
    </div>
    <div class="ndi-side-sections">${sections}</div>
    ${sidebarFooterHTML(combat, state)}`;
}

/** Animate each side card from its previous slide position to its new one. */
function playSidebarSlides(root) {
  const cards = [...root.querySelectorAll(".ndi-side-card[data-target-slide]")];
  if (!cards.some((card) => card.dataset.slide !== card.dataset.targetSlide)) return;
  void root.offsetWidth;
  requestAnimationFrame(() => {
    for (const card of cards) card.dataset.slide = card.dataset.targetSlide;
  });
}

/**
 * Mount the side bar, or patch the mounted one in place (keeps unchanged cards,
 * their images and hover state; changed slide positions animate via CSS).
 */
/** Set root attributes / CSS variables only when they differ (no no-op DOM writes). */
function syncRootAttributes(root, attributes = {}, properties = {}) {
  for (const [name, value] of Object.entries(attributes)) {
    const text = String(value);
    if (root.getAttribute(name) !== text) root.setAttribute(name, text);
  }
  for (const [name, value] of Object.entries(properties)) {
    const text = String(value);
    if (root.style.getPropertyValue(name) !== text) root.style.setProperty(name, text);
  }
}

function mountSidebar(combat, state, snapshot, existing = null) {
  const groups = sidebarLaneGroups(combat, state);
  const root = existing ?? document.createElement("section");
  syncRootAttributes(root, {
    id: SIDEBAR_ID,
    "aria-label": t("NDI.Sidebar.Label"),
    "data-phase": state.phase,
    "data-combat-id": combat.id,
  }, {
    "--ndi-portrait-size": `${currentPortraitSize()}px`,
    "--ndi-portrait-scale": currentPortraitScalePercent() / 100,
    "--ndi-side-density": sidebarDensity(groups),
  });
  patchInnerHTML(root, sidebarInnerHTML(combat, state, groups, snapshot?.slides));

  if (!existing) {
    mountInterfaceElement(root);
    resetSidebarPosition(root);
    restoreDockPosition(root, SIDEBAR_DRAG_KEY);
    enableDrag(root, { storageKey: SIDEBAR_DRAG_KEY, reset: resetSidebarPosition });
    const list = root.querySelector(".ndi-side-sections");
    if (list && snapshot?.scrollTop) list.scrollTop = snapshot.scrollTop;
  }
  bindDockEvents(root, combat, state);
  playSidebarSlides(root);
  return root;
}

function releaseOverflowCloserIfIdle() {
  if (!overflowMenuCloser) return;
  if (document.querySelector(".ndi-overflow-menu:not([hidden])")) return;
  document.removeEventListener("pointerdown", overflowMenuCloser, true);
  document.removeEventListener("keydown", overflowMenuCloser, true);
  overflowMenuCloser = null;
}

/** Settings changes rebuild from scratch (position, scale and layout reset). */
export function remountDock() {
  renderDock({ remount: true });
}

/**
 * Render NelTempo's on-screen UI. Hooks call this often; an already mounted
 * panel is patched in place and untouched when nothing it shows has changed.
 * Pass `{ remount: true }` to rebuild from scratch.
 */
export function renderDock(options = null) {
  const remount = options?.remount === true;
  stopActivationTimerTicker();
  const sidebarSnapshot = captureSidebarSnapshot();
  let sidebarEl = document.getElementById(SIDEBAR_ID);
  let dockEl = document.getElementById(DOCK_ID);
  document.getElementById(LAUNCHER_ID)?.remove();
  if (remount) {
    sidebarEl?.remove();
    dockEl?.remove();
    sidebarEl = null;
    dockEl = null;
  }
  const dropPanels = () => {
    sidebarEl?.remove();
    dockEl?.remove();
    releaseOverflowCloserIfIdle();
  };

  const combat = getCombat();
  // Never remount against a deleted/zombie Combat that still sits on game.combat.
  if (combat && !game.combats?.get?.(combat.id)) {
    dropPanels();
    document.querySelectorAll(`.${MODAL_CLASS}`).forEach((element) => element.remove());
    openPromptIds.clear();
    syncNativeCombatTracker(false);
    return;
  }
  const state = getState(combat);
  syncNativeCombatTracker(Boolean(combat && state?.enabled));
  if (state?.phase !== PHASES.INITIATIVE) {
    document.querySelectorAll(`.${MODAL_CLASS}`).forEach((element) => element.remove());
    openPromptIds.clear();
  }
  if (!combat || !state?.enabled) {
    dropPanels();
    createLauncher();
    return;
  }

  const layout = currentDockLayout();
  // Panels are only reused for the same combat; another combat starts fresh.
  const reusable = (element) => (element?.dataset.combatId === combat.id ? element : null);
  if (layout === DOCK_LAYOUTS.SIDEBAR) {
    const sidebar = mountSidebar(combat, state, sidebarSnapshot, reusable(sidebarEl));
    if (sidebarEl && sidebar !== sidebarEl) sidebarEl.remove();
  } else {
    sidebarEl?.remove();
  }

  // The Initiative phase keeps the roll staging panel; every acting phase is side bar only.
  if (layout === DOCK_LAYOUTS.SIDEBAR && state.phase !== PHASES.INITIATIVE) {
    dockEl?.remove();
    releaseOverflowCloserIfIdle();
    syncActivationTimerTicker(document);
    updateOpenPromptDC(state.enemyDC);
    return;
  }

  const mode = layout === DOCK_LAYOUTS.SIDEBAR ? "stage" : "carousel";
  const existing = reusable(dockEl)?.dataset.renderMode === mode ? dockEl : null;
  if (dockEl && !existing) dockEl.remove();

  const combatants = phaseCombatants(combat, state);
  const root = existing ?? document.createElement("section");
  syncRootAttributes(root, {
    id: DOCK_ID,
    "data-render-mode": mode,
    "data-combat-id": combat.id,
    "data-portrait-scale": currentPortraitScalePercent(),
    "data-phase-bar-scale": currentPhaseBarScalePercent(),
    "data-phase-bar-layout": resolvedPhaseBarLayoutNow(),
  }, {
    "--ndi-portrait-size": `${currentPortraitSize()}px`,
    "--ndi-portrait-scale": currentPortraitScalePercent() / 100,
    "--ndi-phase-bar-scale": currentPhaseBarScalePercent() / 100,
    "--ndi-max-width": `${game.settings.get(MODULE_ID, SETTINGS.MAX_WIDTH)}vw`,
  });
  // Do not use Chromium zoom on the dock root — it shrinks all hit targets. Portrait visuals scale via CSS vars.
  // Never set an inline z-index — CSS interface-layer variable owns stacking.
  if (root.classList.contains("is-sidebar-stage") !== (mode === "stage")) root.classList.toggle("is-sidebar-stage", mode === "stage");
  patchInnerHTML(
    root,
    mode === "stage"
      ? sidebarInitiativeStageHTML(combat, combatants, state)
      : `${portraitStageHTML(combatants, state)}${bottomBarHTML(combat, state)}`,
  );
  if (!existing) {
    root.style.top = `${game.settings.get(MODULE_ID, SETTINGS.VERTICAL_OFFSET)}px`;
    mountInterfaceElement(root);
    restoreDockPosition(root);
    enableDrag(root);
  }
  bindDockEvents(root, combat, state);
  releaseOverflowCloserIfIdle();
  syncActivationTimerTicker(document);
  updateOpenPromptDC(state.enemyDC);
}

/**
 * Foundry keybinding entry: End Turn for exactly one eligible owned combatant.
 * Uses the existing requestAction/authority path. Notifies only when explicitly illegal.
 */
export async function endCurrentTurnFromKeybinding() {
  if (isTextEntryTarget(document.activeElement)) return { ok: false, reason: "text-entry" };
  const combat = getCombat();
  const state = getState(combat);
  if (!combat || !state?.enabled) {
    ui?.notifications?.warn?.(t("NDI.Error.NotActive"));
    return { ok: false, reason: "not-active" };
  }
  const eligible = eligibleOwnedEndTurnCombatants(combat, state);
  if (eligible.length !== 1) {
    ui?.notifications?.warn?.(t("NDI.Keybinding.EndCurrentTurn.NotEligible"));
    return { ok: false, reason: "not-eligible", count: eligible.length };
  }
  const combatant = eligible[0];
  await requestAction(REQUESTS.END_TURN, { combatantId: combatant.id });
  return { ok: true, combatantId: combatant.id };
}

function closePrompt(modal) {
  if (!modal) return;
  openPromptIds.delete(modal.dataset.promptKey);
  modal.remove();
}

export async function openInitiativePrompt(combatantId, promptData = null) {
  const combat = getCombat();
  const state = getState(combat);
  const combatant = getCombatant(combat, combatantId);
  if (!combat || !state?.enabled || !combatant?.actor) return;
  if (!game.user.isGM && !userCanOwnCombatant(game.user, combatant)) return;
  const effectiveRound = Number(promptData?.round ?? state.round ?? 1);
  const effectivePromptId = String(promptData?.promptId ?? state.promptId ?? "");
  const effectiveDC = Number(promptData?.dc ?? state.enemyDC ?? 10);
  // A remote client can receive the prompt socket a fraction before its local
  // Combat document reaches the new Initiative phase. Accept a current/future
  // GM prompt payload instead of silently discarding it during that race.
  if (!promptData && state.phase !== PHASES.INITIATIVE) return;
  if (promptData && effectiveRound < Number(state.round ?? 1)) return;
  const currentResult = Number(state.round ?? 1) === effectiveRound
    ? resultForCurrentRound(state, combatant.id)
    : null;
  const currentLane = Number(state.round ?? 1) === effectiveRound
    ? combatantPhase(state, combatant.id, combatantSide(combatant))
    : PLACEMENTS.PENDING;
  if (currentResult || currentLane !== PLACEMENTS.PENDING || isUnconscious(combatant)) return;
  if (!effectivePromptId) return;

  const promptKey = `${combat.id}.${effectivePromptId}.${combatant.id}`;
  if (openPromptIds.has(promptKey)) return;
  openPromptIds.add(promptKey);

  const choices = standardSkillChoices(combatant.actor);
  const selected = promptData?.selectedSkill ?? suggestedSkillFor(combatant, state);
  const options = choices
    .map((choice) => `<option value="${escapeHTML(choice.slug)}" ${choice.slug === selected ? "selected" : ""}>${escapeHTML(choice.label)}${choice.mod == null ? "" : ` (${choice.mod >= 0 ? "+" : ""}${choice.mod})`}</option>`)
    .join("");
  const modal = document.createElement("div");
  modal.className = `${MODAL_CLASS} ndi-modal-backdrop`;
  modal.dataset.promptKey = promptKey;
  modal.innerHTML = `<form class="ndi-modal-card">
      <header><i class="fa-solid fa-dice-d20"></i> ${escapeHTML(t("NDI.Prompt.Title"))}</header>
      <img src="${escapeHTML(portraitFor(combatant))}" alt="${escapeHTML(combatantName(combatant))}">
      <h3>${escapeHTML(combatantName(combatant))}</h3>
      <p>${t("NDI.Prompt.RoundDC", { round: Number(effectiveRound), dc: `<strong class="ndi-prompt-dc">${Number(effectiveDC)}</strong>` })}</p>
      <label>${escapeHTML(t("NDI.Prompt.Skill"))}
        <select name="skill">${options}</select>
      </label>
      <p class="ndi-modal-help">${escapeHTML(t("NDI.Prompt.Help"))}</p>
      <footer>
        <button type="button" data-modal-action="cancel">${escapeHTML(t("NDI.Prompt.Later"))}</button>
        <button type="submit" class="ndi-primary"><i class="fa-solid fa-dice-d20"></i> ${escapeHTML(t("NDI.Prompt.Roll"))}</button>
      </footer>
    </form>`;
  document.body.append(modal);

  modal.querySelector('[data-modal-action="cancel"]')?.addEventListener("click", () => closePrompt(modal));
  modal.querySelector("form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const skill = new FormData(event.currentTarget).get("skill");
    const reopenData = { ...promptData, selectedSkill: String(skill) };
    // The PF2e modifier dialog is a second application. Close our full-screen
    // backdrop before opening it so the native roll dialog is not trapped
    // behind the Dynamic Initiative prompt.
    closePrompt(modal);
    try {
      const latestState = getState(combat);
      const rollDC = Number(
        latestState?.round === effectiveRound ? latestState.enemyDC : effectiveDC,
      );
      const result = await rollDynamicInitiative(combatant, {
        skill: String(skill),
        dc: rollDC,
        initial: Boolean(promptData?.initial ?? latestState?.initialInitiativePending),
      });
      if (!result) {
        void openInitiativePrompt(combatantId, reopenData);
        return;
      }
      const placement = phaseForResult(result.total, rollDC);
      ui.notifications.info(
        t("NDI.Prompt.Rolled", { name: combatantName(combatant), total: result.total, phase: phaseLabel(placement) }),
      );
      await requestAction(REQUESTS.SUBMIT_ROLL, {
        combatantId: combatant.id,
        promptId: effectivePromptId,
        total: result.total,
        skill: result.skill,
        label: result.label,
      });
    } catch (error) {
      console.error(`${MODULE_ID} | Initiative prompt failed`, error);
      ui.notifications.error(error.message ?? t("NDI.Prompt.RollFailed"));
      void openInitiativePrompt(combatantId, reopenData);
    }
  });
}

function updateOpenPromptDC(dc) {
  document.querySelectorAll(`.${MODAL_CLASS} .ndi-prompt-dc`).forEach((element) => {
    element.textContent = String(dc);
  });
}

export function handleInitiativePrompt(prompt) {
  const combat = game.combats.get(prompt.combatId);
  if (!combat || getCombat()?.id !== combat.id) return;
  const state = getState(combat);
  if (!state?.enabled) return;
  // The socket can arrive before the Combat flag update on a remote client.
  // Treat the GM-issued prompt payload as authoritative for this prompt.
  if (Number(prompt.round ?? 0) < Number(state.round ?? 0)) return;

  const combatants = game.user.isGM
    ? combat.combatants.filter(
        (combatant) =>
          combatantSide(combatant) === "party" &&
          !isUnavailable(combatant) &&
          activePlayerOwners(combatant).length === 0,
      )
    : ownedPartyCombatants(combat, game.user);

  if (!game.settings.get(MODULE_ID, SETTINGS.AUTO_OPEN_PROMPTS)) return;
  for (const combatant of combatants) void openInitiativePrompt(combatant.id, prompt);
}

export function removeUI() {
  stopActivationTimerTicker();
  document.getElementById(DOCK_ID)?.remove();
  document.getElementById(SIDEBAR_ID)?.remove();
  document.getElementById(LAUNCHER_ID)?.remove();
  document.querySelectorAll(`.${MODAL_CLASS}`).forEach((element) => element.remove());
  openPromptIds.clear();
  if (overflowMenuCloser) {
    document.removeEventListener("pointerdown", overflowMenuCloser, true);
    document.removeEventListener("keydown", overflowMenuCloser, true);
    overflowMenuCloser = null;
  }
  syncNativeCombatTracker(false);
}

export function syncNativeCombatTracker(active) {
  document.body?.classList.toggle("ndi-suppress-native-tracker", active);

  const trackerRoots = document.querySelectorAll(
    "#combat-tracker, .combat-tracker, [data-tab='combat'][data-group='primary']",
  );
  for (const tracker of trackerRoots) {
    const application = tracker.closest(".application, .app");
    if (application && application.id !== "sidebar" && !application.closest("#sidebar")) {
      application.classList.toggle("ndi-native-tracker-hidden", active);
    } else {
      tracker.classList.toggle("ndi-native-tracker-hidden", active);
    }
  }
}
