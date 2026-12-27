/**
 * Shared NelTempo UI helpers: ids, translation, phase/turn predicates, portrait status,
 * live activation timers, drag/position handling and layout resolution.
 */
import {
  DOCK_LAYOUTS,
  MODULE_ID,
  SETTINGS,
  TIMING_MODES,
} from "./constants.js";
import { findPhaseRecord, phaseDurationMs } from "./phase-timing.js";
import { formatCountdownDisplay } from "./countdown.js";
import {
  canEndTurn,
  canReopenTurn,
  combatantLifecycleUiStatus,
  getCombatantLifecycleStatus,
  isLifecyclePhase,
  isTurnEndedComplete,
  lifecycleProgress,
  LIFECYCLE_STATUS,
  retryableEndCandidates,
  retryableStartCandidates,
} from "./lifecycle.js";
import { PLACEMENTS } from "./placement-editor.js";
import { isFollower, linkFor } from "./groups.js";
import { PHASES, combatantPhase, nextPhaseFor, resultForCurrentRound } from "./state.js";
import { activationDurationMs, formatActivationDuration, formatActivationDurationAria } from "./activation-timing.js";
import { isTimingEnforced } from "./timing-service.js";
import {
  evaluateDelayEligibility,
  evaluateEndTurnEligibility,
  evaluateReopenEligibility,
  timingBadgeFor,
} from "./timing.js";
import {
  canUserSeeCombatant,
  combatantSide,
  escapeHTML,
  getCombat,
  isUnavailable,
  isUnconscious,
  userCanOwnCombatant,
} from "./utils.js";

export const DOCK_ID = "ndi-dock";

export const SIDEBAR_ID = "ndi-sidebar";

export const LAUNCHER_ID = "ndi-launcher";

export const MODAL_CLASS = "ndi-initiative-modal";

const DRAG_KEY = `${MODULE_ID}.dock-position`;

export const SIDEBAR_DRAG_KEY = `${MODULE_ID}.sidebar-position`;

/** Portrait cards in either layout: carousel `.ndi-portrait` or side-bar `.ndi-side-card`. */
export const PORTRAIT_CARD_SELECTOR = ".ndi-portrait[data-combatant-id], .ndi-side-card[data-combatant-id]";

let activationTimerInterval = null;

export function activationTimerPresentationEnabled() {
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
export function phaseTimerHTML(state) {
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

export function syncActivationTimerTicker(root) {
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

export function t(key, data) {
  try {
    return data ? game.i18n.format(key, data) : game.i18n.localize(key);
  } catch (_error) {
    return key;
  }
}

export function phaseLabel(phase) {
  const key = {
    [PHASES.INITIATIVE]: "NDI.Phase.Initiative",
    [PHASES.VANGUARD]: "NDI.Phase.Vanguard",
    [PHASES.ENEMY]: "NDI.Phase.Enemy",
    [PHASES.REARGUARD]: "NDI.Phase.Rearguard",
    [PHASES.HAZARD]: "NDI.Phase.Hazard",
  }[phase];
  return key ? t(key) : phase;
}

/** Does anything act in the Hazard phase this round? (GM-facing: counts hidden hazards too.) */
export function combatHasHazards(combat, state) {
  return [...(combat?.combatants ?? [])].some((combatant) =>
    !isUnavailable(combatant) && combatantPhase(state, combatant.id, combatantSide(combatant)) === PHASES.HAZARD);
}

/** The phase "Next Phase" leads to, skipping Hazard when there are no hazards. */
export function upcomingPhase(state, combat = getCombat()) {
  return nextPhaseFor(state.phase, { hasHazards: combatHasHazards(combat, state) });
}

export function isTurnFinished(state, combatantId) {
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

export function lifecycleIsOpen(state) {
  return state.lifecycle?.status === LIFECYCLE_STATUS.OPEN;
}

export function lifecycleBusy(state) {
  const status = state.lifecycle?.status;
  return [LIFECYCLE_STATUS.PREPARING, LIFECYCLE_STATUS.STARTING, LIFECYCLE_STATUS.ENDING].includes(status);
}

/** Combatants the local user may see: GM-hidden ones are left out for players. */
export function visibleCombatants(combat) {
  return [...(combat?.combatants ?? [])].filter((combatant) => canUserSeeCombatant(combatant));
}

/** Ids used for on-screen progress counts, so players never count hidden combatants. */
export function displayCombatantIds(combat) {
  return visibleCombatants(combat).map((combatant) => combatant.id);
}

/**
 * Ids for "ended/total" text: a squad or a master with companions counts once
 * (followers end with their leader). Advancement checks keep using
 * displayCombatantIds so a stuck follower still holds the phase.
 */
export function groupedProgressIds(combat, state) {
  const ids = displayCombatantIds(combat);
  const visible = new Set(ids);
  return ids.filter((id) => {
    const link = linkFor(state, id);
    return !link || !visible.has(link.leader);
  });
}

export function phaseCombatants(combat, state) {
  return withoutGroupedFollowers(phaseCombatantsAll(combat, state), state);
}

/** Drop companions/squad members whose leader is already in the list. */
function withoutGroupedFollowers(combatants, state) {
  const ids = new Set(combatants.map((combatant) => combatant.id));
  return combatants.filter((combatant) => {
    const link = linkFor(state, combatant.id);
    return !link || !ids.has(link.leader);
  });
}

function phaseCombatantsAll(combat, state) {
  const combatants = visibleCombatants(combat).filter((combatant) => !isUnavailable(combatant));
  switch (state.phase) {
    case PHASES.INITIATIVE:
      // Companions don't roll; they appear with their master once placed.
      return combatants.filter((combatant) => combatantSide(combatant) === "party" && !isFollower(state, combatant.id));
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
    case PHASES.HAZARD:
      return combatants.filter(
        (combatant) => combatantPhase(state, combatant.id, combatantSide(combatant)) === PHASES.HAZARD,
      );
    default:
      return [];
  }
}

export function canUserClaim(combatant, state) {
  if (isTurnFinished(state, combatant.id)) return false;
  if (lifecycleBusy(state)) return false;
  // Free switching: another active combatant no longer blocks claim.
  if (state.phase === PHASES.ENEMY || state.phase === PHASES.HAZARD) return game.user.isGM;
  return game.user.isGM || userCanOwnCombatant(game.user, combatant);
}

export function canUserEndTurn(combatant, state) {
  if (!isLifecyclePhase(state.phase) || !state.lifecycle) return false;
  if (!canEndTurn(state.lifecycle, combatant.id)) return false;
  const enforce = isTimingEnforced();
  const eligibility = evaluateEndTurnEligibility(state.lifecycle, combatant.id, { enforce });
  if (!eligibility.allowed) return false;
  if (game.user.isGM) return true;
  return userCanOwnCombatant(game.user, combatant);
}

export function canUserReopen(combatant, state) {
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

export function endTurnDisabledReason(combatant, state) {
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

/** The same rule the GM's side applies, so an enabled Delay button always does something. */
export function delayEligibilityFor(combatant, state) {
  const start = state.lifecycle?.turns?.[combatant.id]?.startStatus;
  if (start && start !== "completed") return { allowed: false, reason: "not-started", blockReason: null, overrideType: null };
  return evaluateDelayEligibility(state.lifecycle, combatant.id, { enforce: isTimingEnforced() });
}

export function timingBadgeLabel(key) {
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
export function isPortraitOverlayBadge(key) {
  return (
    key === "must-act-first" ||
    key === "waiting-confused" ||
    key === "gm-override" ||
    key === "resume-allowed"
  );
}

export function portraitOverlayBadgeClass(key) {
  if (key === "must-act-first") return "is-priority-badge";
  if (key === "waiting-confused") return "is-waiting-badge";
  if (key === "gm-override" || key === "resume-allowed") return "is-override-badge";
  return "";
}

export function delayTooltip(combatant, state) {
  const eligibility = delayEligibilityFor(combatant, state);
  if (eligibility.allowed) return t("NDI.Control.Delay");
  if (eligibility.reason === "not-started") return endTurnDisabledReason(combatant, state) ?? t("NDI.Error.DelayUnavailable");
  if (eligibility.blockReason === "confused") return t("NDI.Timing.CannotDelayConfused");
  if (eligibility.blockReason === "restrained") return t("NDI.Timing.CannotDelayRestrained");
  if (eligibility.blockReason === "grabbed") return t("NDI.Timing.CannotDelayGrabbed");
  return t("NDI.Timing.DelayBlocked");
}

export function statusFor(combatant, state) {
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

export function portraitClasses(combatant, state, baseClass = "ndi-portrait") {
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
export function isLocallyControlledCombatant(combatant) {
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

export function gmTimingMenuHTML(combatant, state) {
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

export function countdownPillHTML(state) {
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

export function gmOverflowItemsHTML(combat, state) {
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
  items += `<button type="button" data-action="group-identical"><i class="fa-solid fa-layer-group"></i> ${escapeHTML(t("NDI.Group.GroupIdentical"))}</button>`;
  items += `<button type="button" data-action="undo"><i class="fa-solid fa-rotate-left"></i> ${escapeHTML(t("NDI.Control.Undo"))}</button>`;
  items += `<button type="button" class="ndi-danger" data-action="end-combat"><i class="fa-solid fa-flag-checkered"></i> ${escapeHTML(t("NDI.Control.End"))}</button>`;
  return items;
}

export function eligibleOwnedEndTurnCombatants(combat, state) {
  return [...combat.combatants].filter(
    (combatant) => userCanOwnCombatant(game.user, combatant) && canUserEndTurn(combatant, state),
  );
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

export function skillOptionsHTML(selected) {
  const skills = [["last-used", t("NDI.Skill.LastUsed")], ...SUGGESTED_SKILLS.map((slug) => [slug, skillLabel(slug)])];
  return skills
    .map(([slug, label]) => `<option value="${slug}" ${selected === slug ? "selected" : ""}>${escapeHTML(label)}</option>`)
    .join("");
}

export function gmRecoveryControlsHTML(state) {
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

export function restoreDockPosition(root, storageKey = DRAG_KEY) {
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
  // Back to the CSS default: centred over the free map area.
  root.style.left = "";
  root.style.top = `${game.settings.get(MODULE_ID, SETTINGS.VERTICAL_OFFSET)}px`;
  root.style.transform = "";
  fitToCanvasArea(root);
}

/**
 * The map area left free by Foundry's UI: between the scene controls on the
 * left and the sidebar on the right (expanded or collapsed).
 */
export function canvasFreeArea() {
  const width = window.innerWidth;
  const controls = document.getElementById("scene-controls")?.getBoundingClientRect?.();
  const sidebar = document.getElementById("sidebar")?.getBoundingClientRect?.();
  const left = controls && controls.width > 0 && controls.right < width / 3 ? controls.right : 0;
  const right = sidebar && sidebar.width > 0 && sidebar.left > width / 2 ? sidebar.left : width;
  return { left, right, width: Math.max(0, right - left), center: (left + right) / 2 };
}

/** Hand the free area to the dock's CSS (only writes when it changed). */
export function fitToCanvasArea(root) {
  if (!root) return;
  const area = canvasFreeArea();
  const values = { "--ndi-free-center": `${Math.round(area.center)}px`, "--ndi-free-width": `${Math.round(area.width)}px` };
  for (const [name, value] of Object.entries(values)) {
    if (root.style.getPropertyValue(name) !== value) root.style.setProperty(name, value);
  }
}

export function enableDrag(root, { storageKey = DRAG_KEY, reset = resetDockPosition } = {}) {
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
    // From here on the user decides where it goes, so it no longer has to be shorter for NelChat's panel.
    root.style.removeProperty("--ndi-side-limit");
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

export function lifecycleStatusPip(combatant, state) {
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

export function placementPhaseLabel(phase) {
  switch (phase) {
    case PLACEMENTS.VANGUARD:
      return t("NDI.Phase.Vanguard");
    case PLACEMENTS.ENEMY:
      return t("NDI.Phase.Enemy");
    case PLACEMENTS.REARGUARD:
      return t("NDI.Phase.Rearguard");
    case PLACEMENTS.HAZARD:
      return t("NDI.Phase.Hazard");
    case PLACEMENTS.PENDING:
      return t("NDI.Placement.AwaitingRoll");
    default:
      return phase;
  }
}

/**
 * Persistent dock/launcher mount on document.body.
 * Stacking is owned by CSS --ndi-interface-z (below Foundry --z-index-window).
 * Do not set inline z-index or reorder Foundry application windows.
 */
export function mountInterfaceElement(element) {
  document.body.append(element);
}

/** This device's layout: its own choice if set, otherwise the GM's world default. */
export function resolveDockLayout(clientChoice, worldChoice) {
  const valid = Object.values(DOCK_LAYOUTS);
  if (valid.includes(clientChoice)) return clientChoice;
  return valid.includes(worldChoice) ? worldChoice : DOCK_LAYOUTS.CAROUSEL;
}

export function currentDockLayout() {
  const read = (key) => {
    try {
      return game.settings.get(MODULE_ID, key);
    } catch (_error) {
      return null;
    }
  };
  return resolveDockLayout(read(SETTINGS.DOCK_LAYOUT_CLIENT), read(SETTINGS.DOCK_LAYOUT));
}

/**
 * Mount the side bar, or patch the mounted one in place (keeps unchanged cards,
 * their images and hover state; changed slide positions animate via CSS).
 */
/** Set root attributes / CSS variables only when they differ (no no-op DOM writes). */
export function syncRootAttributes(root, attributes = {}, properties = {}) {
  for (const [name, value] of Object.entries(attributes)) {
    const text = String(value);
    if (root.getAttribute(name) !== text) root.setAttribute(name, text);
  }
  for (const [name, value] of Object.entries(properties)) {
    const text = String(value);
    if (root.style.getPropertyValue(name) !== text) root.style.setProperty(name, text);
  }
}
