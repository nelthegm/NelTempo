/**
 * Carousel layout: horizontal portrait dock, Initiative zones and the phase bar.
 */
import { portraitStatusEnabled, portraitStatusStripHTML, reactionPipHTML } from "./portrait-status.js";
import { shouldGlowYourTurn } from "./turn-cue.js";
import { PHASE_BAR_LAYOUTS } from "./constants.js";
import {
  canEndTurn,
  getCombatantLifecycleStatus,
  isLifecyclePhase,
  lifecycleProgress,
  LIFECYCLE_STATUS,
} from "./lifecycle.js";
import { PLACEMENTS, placementForCurrentRound, queuedCorrectionFor } from "./placement-editor.js";
import { portraitSrc } from "./dom-patch.js";
import { currentPhaseBarScalePercent, resolvedPhaseBarLayoutNow } from "./presentation.js";
import {
  PHASES,
  combatantPhase,
  nextPhase,
  resultForCurrentRound,
} from "./state.js";
import { activationDurationMs, formatActivationDuration, formatActivationDurationAria } from "./activation-timing.js";
import { isTimingEnforced } from "./timing-service.js";
import { evaluateReopenEligibility, timingBadgeFor } from "./timing.js";
import {
  combatantSide,
  escapeHTML,
  getCombatant,
  isUnconscious,
  displayCombatantName as combatantName,
  displayPortraitFor as portraitFor,
  userCanOwnCombatant,
} from "./utils.js";
import {
  activationTimerPresentationEnabled,
  canUserEndTurn,
  canUserReopen,
  countdownPillHTML,
  delayEligibilityFor,
  delayTooltip,
  displayCombatantIds,
  eligibleOwnedEndTurnCombatants,
  endTurnDisabledReason,
  gmOverflowItemsHTML,
  gmRecoveryControlsHTML,
  gmTimingMenuHTML,
  isLocallyControlledCombatant,
  isPortraitOverlayBadge,
  isTurnFinished,
  lifecycleBusy,
  lifecycleIsOpen,
  lifecycleStatusPip,
  phaseLabel,
  phaseTimerHTML,
  placementPhaseLabel,
  portraitClasses,
  portraitOverlayBadgeClass,
  skillOptionsHTML,
  statusFor,
  t,
  timingBadgeLabel,
} from "./ui-shared.js";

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

  // Status belongs to the combat phases; the Initiative staging cards stay clean.
  const showStatus = portraitStatusEnabled() && isLifecyclePhase(state.phase);
  const statusStrip = showStatus ? portraitStatusStripHTML(combatant) : "";
  const reactionPip = showStatus
    ? reactionPipHTML(combatant, state, { canToggle: userCanOwnCombatant(game.user, combatant) })
    : "";
  const glow = shouldGlowYourTurn(combatant, state) ? " is-your-turn" : "";

  return `<article class="${portraitClasses(combatant, state)}${glow}" data-combatant-id="${combatant.id}">
    <button type="button" class="ndi-portrait-main" data-action="activate-portrait" data-combatant-id="${combatant.id}" title="${escapeHTML(portraitTip)}" aria-label="${escapeHTML(portraitTip)}">
      <span class="ndi-image-wrap">
        <img src="${escapeHTML(portraitSrc(portraitFor(combatant)))}" alt="${escapeHTML(combatantName(combatant))}" draggable="false">
        ${resultBadge}
        ${endedBadge}
        ${lifecyclePip}
        ${timingBadge}
        ${isLocallyControlledCombatant(combatant) ? `<span class="ndi-token-selected" title="${escapeHTML(t("NDI.Portrait.TokenSelected"))}" aria-label="${escapeHTML(t("NDI.Portrait.TokenSelected"))}"><i class="fa-solid fa-crosshairs" aria-hidden="true"></i></span>` : ""}
        ${statusStrip}
      </span>
      ${activationTimer}
      <span class="ndi-name">${escapeHTML(combatantName(combatant))}</span>
      <span class="ndi-status">${escapeHTML(statusFor(combatant, state))}</span>
    </button>
    ${reactionPip}
    <span class="ndi-card-actions">${rollButton}${delayButton}${gmCorrect}${placementEdit}</span>
    <div class="ndi-turn-controls">${turnControls}${gmTiming}${placementHint}</div>
  </article>`;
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

export function portraitStageHTML(combatants, state) {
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

export function bottomBarHTML(combat, state) {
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
