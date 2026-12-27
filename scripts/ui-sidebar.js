/**
 * Side Bar layout: vertical cutaway column, its footer, and the compact Initiative stage.
 */
import { healthView, portraitStatusEnabled, portraitStatusStripHTML, reactionPipHTML } from "./portrait-status.js";
import { shouldGlowYourTurn } from "./turn-cue.js";
import { formatCountdownDisplay } from "./countdown.js";
import {
  canEndTurn,
  getCombatantLifecycleStatus,
  isLifecyclePhase,
  lifecycleProgress,
  LIFECYCLE_STATUS,
} from "./lifecycle.js";
import { PLACEMENTS } from "./placement-editor.js";
import { LINK_KINDS, followersOf, isFollower, linkFor } from "./groups.js";
import { portraitSrc } from "./dom-patch.js";
import {
  combatantPhase,
  hasRolled,
  PHASES,
  resultForCurrentRound,
} from "./state.js";
import { activationDurationMs, formatActivationDuration, formatActivationDurationAria } from "./activation-timing.js";
import { columnBlock, sidebarLimit, sidebarMiddle } from "./presentation.js";
import { isTimingEnforced } from "./timing-service.js";
import { evaluateReopenEligibility, timingBadgeFor } from "./timing.js";
import {
  combatantSide,
  escapeHTML,
  getCombatant,
  isUnavailable,
  isUnconscious,
  displayCombatantName as combatantName,
  displayPortraitFor as portraitFor,
  userCanOwnCombatant,
} from "./utils.js";
import {
  SIDEBAR_ID,
  activationTimerPresentationEnabled,
  canUserEndTurn,
  canUserReopen,
  delayEligibilityFor,
  delayTooltip,
  displayCombatantIds,
  eligibleOwnedEndTurnCombatants,
  endTurnDisabledReason,
  gmOverflowItemsHTML,
  gmTimingMenuHTML,
  isLocallyControlledCombatant,
  isPortraitOverlayBadge,
  isTurnFinished,
  lifecycleBusy,
  lifecycleIsOpen,
  phaseLabel,
  phaseTimerHTML,
  portraitClasses,
  portraitOverlayBadgeClass,
  skillOptionsHTML,
  statusFor,
  t,
  timingBadgeLabel,
  visibleCombatants,
  upcomingPhase,
  groupedProgressIds,
} from "./ui-shared.js";

const SIDEBAR_LANES = Object.freeze([
  { lane: PHASES.VANGUARD, icon: "fa-forward", key: "NDI.Phase.Vanguard" },
  { lane: PHASES.ENEMY, icon: "fa-skull", key: "NDI.Phase.Enemy" },
  { lane: PHASES.REARGUARD, icon: "fa-shield", key: "NDI.Phase.Rearguard" },
  { lane: PHASES.HAZARD, icon: "fa-triangle-exclamation", key: "NDI.Phase.Hazard", onlyWhenUsed: true },
]);

/** Group every available combatant by its current-round lane. Awaiting party members are omitted. */
export function sidebarLaneGroups(combat, state) {
  const groups = { [PHASES.VANGUARD]: [], [PHASES.ENEMY]: [], [PHASES.REARGUARD]: [], [PHASES.HAZARD]: [] };
  const order = new Map();
  let index = 0;
  const visible = visibleCombatants(combat);
  const shownLeaders = new Set(visible.filter((combatant) => !isUnavailable(combatant)).map((combatant) => combatant.id));
  for (const combatant of visible) {
    order.set(combatant.id, index++);
    if (isUnavailable(combatant)) continue;
    // Companions and squad members are drawn with their leader's card.
    const link = linkFor(state, combatant.id);
    if (link && shownLeaders.has(link.leader)) continue;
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

function sidebarIconButton({ action, icon, label, combatantId = null, classes = "", disabled = false, text = "" }) {
  const idAttr = combatantId ? ` data-combatant-id="${escapeHTML(combatantId)}"` : "";
  const disabledAttr = disabled ? ' disabled aria-disabled="true"' : "";
  return `<button type="button" class="ndi-side-icon ${classes}" data-action="${action}"${idAttr}${text ? ` data-label="${escapeHTML(text)}"` : ""} title="${escapeHTML(label)}" aria-label="${escapeHTML(label)}"${disabledAttr}>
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

/** Visible, available members of a squad led by this card (leader excluded). */
function squadMembers(combat, state, leaderId) {
  return followersOf(state, leaderId, LINK_KINDS.SQUAD)
    .map((id) => combat?.combatants?.get?.(id))
    .filter((member) => member && !isUnavailable(member) && visibleCombatants(combat).includes(member));
}

function squadHealthHTML(members) {
  if (!portraitStatusEnabled()) return "";
  const bars = members.map((member) => {
    const view = healthView(member);
    if (!view) return "";
    const tierClass = `is-${view.tier}`;
    return `<span class="ndi-squad-hp ${tierClass}" title="${escapeHTML(combatantName(member))}"><span style="width:${Math.round(view.ratio * 100)}%"></span></span>`;
  }).join("");
  return bars ? `<span class="ndi-squad-health">${bars}</span>` : "";
}

function sidebarCompanionCardHTML(companion, master, masterSlide, state, previousSlides) {
  const previous = previousSlides?.get(companion.id) ?? "enter";
  const slide = isTurnFinished(state, companion.id) && masterSlide !== "rest" ? "done" : masterSlide;
  const name = combatantName(companion);
  const tip = `${t("NDI.Group.Companion", { name: combatantName(master) })}\n${name}`;
  const showStatus = portraitStatusEnabled();
  const statusStrip = showStatus ? portraitStatusStripHTML(companion) : "";
  const reactionPip = showStatus
    ? reactionPipHTML(companion, state, { canToggle: userCanOwnCombatant(game.user, companion) })
    : "";
  const edit = game.user.isGM
    ? `<span class="ndi-side-actions">${sidebarIconButton({ action: "edit-placement", icon: "fa-pen-to-square", label: t("NDI.Placement.Edit"), combatantId: companion.id })}</span>`
    : "";
  return `<article class="${portraitClasses(companion, state, "ndi-side-card")} is-companion" data-combatant-id="${companion.id}" data-leader-id="${master.id}" data-slide="${previous}" data-target-slide="${slide}">
    <button type="button" class="ndi-side-card-main" data-action="activate-portrait" data-combatant-id="${companion.id}" title="${escapeHTML(tip)}" aria-label="${escapeHTML(tip)}">
      <span class="ndi-side-frame">
        <img src="${escapeHTML(portraitSrc(portraitFor(companion)))}" alt="" draggable="false">
        <span class="ndi-side-name"><i class="fa-solid fa-paw" aria-hidden="true"></i> ${escapeHTML(name)}</span>
        ${statusStrip}
      </span>
    </button>
    ${reactionPip}
    ${edit}
  </article>`;
}

/**
 * PF2e keeps familiars out of the encounter: they act on their master's turn
 * and PF2e runs their effects at the master's turn boundaries. Show the
 * master's familiar under the master's card anyway (display only).
 */
export function pf2eFamiliarFor(combat, master) {
  let familiar = null;
  try {
    familiar = master?.actor?.familiar ?? null;
  } catch (_error) {
    familiar = null;
  }
  if (!familiar || familiar.type !== "familiar") return null;
  // A familiar that is a combatant after all is drawn through its link instead.
  if ([...(combat?.combatants ?? [])].some((c) => c.actorId === familiar.id)) return null;
  return familiar;
}

function sidebarFamiliarCardHTML(familiar, master, masterSlide, previousSlides) {
  const key = `familiar-${familiar.id}`;
  const previous = previousSlides?.get(key) ?? "enter";
  const name = familiar.name ?? "";
  const tip = `${t("NDI.Group.Companion", { name: combatantName(master) })}\n${name}`;
  const token = familiar.getActiveTokens?.(false, true)?.[0] ?? null;
  const img = token?.texture?.src ?? familiar.img ?? "icons/svg/mystery-man.svg";
  const statusStrip = portraitStatusEnabled()
    ? portraitStatusStripHTML({ id: key, actor: familiar, token, hidden: false })
    : "";
  return `<article class="ndi-side-card ndi-portrait-familiar is-companion is-familiar" data-familiar-actor-id="${escapeHTML(familiar.id)}" data-companion-key="${key}" data-leader-id="${master.id}" data-slide="${previous}" data-target-slide="${masterSlide}">
    <button type="button" class="ndi-side-card-main" data-action="activate-familiar" data-actor-id="${escapeHTML(familiar.id)}" title="${escapeHTML(tip)}" aria-label="${escapeHTML(tip)}">
      <span class="ndi-side-frame">
        <img src="${escapeHTML(portraitSrc(img))}" alt="" draggable="false">
        <span class="ndi-side-name"><i class="fa-solid fa-paw" aria-hidden="true"></i> ${escapeHTML(name)}</span>
        ${statusStrip}
      </span>
    </button>
  </article>`;
}

function sidebarCardHTML(combatant, lane, state, previousSlides, combat = null) {
  const slide = sidebarSlideFor(combatant, lane, state);
  const previous = previousSlides?.get(combatant.id) ?? "enter";
  const result = resultForCurrentRound(state, combatant.id);
  const life = state.lifecycle ? getCombatantLifecycleStatus(state.lifecycle, combatant.id) : null;
  const squad = squadMembers(combat, state, combatant.id);
  const baseName = combatantName(combatant);
  const name = squad.length ? `${baseName} ×${squad.length + 1}` : baseName;
  const status = statusFor(combatant, state);
  const tip = `${name} · ${status}\n${game.user.isGM ? t("NDI.Portrait.ActivateAndEditTip") : t("NDI.Portrait.ActivateToken")}`;

  const resultBadge = hasRolled(result)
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
  const showStatus = portraitStatusEnabled();
  const statusStrip = showStatus
    ? (squad.length ? squadHealthHTML([combatant, ...squad]) : portraitStatusStripHTML(combatant))
    : "";
  const reactionPip = showStatus && !squad.length
    ? reactionPipHTML(combatant, state, { canToggle: userCanOwnCombatant(game.user, combatant) })
    : "";
  const classes = [
    portraitClasses(combatant, state, "ndi-side-card"),
    `is-lane-${lane}`,
    squad.length ? "is-squad" : "",
    pinned ? "is-actions-pinned" : "",
    shouldGlowYourTurn(combatant, state) ? "is-your-turn" : "",
  ].filter(Boolean).join(" ");

  const companions = combat
    ? followersOf(state, combatant.id, LINK_KINDS.COMPANION)
      .map((id) => combat.combatants?.get?.(id))
      .filter((companion) => companion && !isUnavailable(companion) && visibleCombatants(combat).includes(companion))
      .map((companion) => sidebarCompanionCardHTML(companion, combatant, slide, state, previousSlides))
      .join("")
    : "";
  const familiar = combat ? pf2eFamiliarFor(combat, combatant) : null;
  const familiarCard = familiar ? sidebarFamiliarCardHTML(familiar, combatant, slide, previousSlides) : "";
  const squadAttr = squad.length ? ` data-squad-size="${squad.length + 1}"` : "";
  return `<article class="${classes}" data-combatant-id="${combatant.id}"${squadAttr} data-slide="${previous}" data-target-slide="${slide}">
    <button type="button" class="ndi-side-card-main" data-action="activate-portrait" data-combatant-id="${combatant.id}" title="${escapeHTML(tip)}" aria-label="${escapeHTML(`${name}: ${status}`)}">
      <span class="ndi-side-frame">
        <img src="${escapeHTML(portraitSrc(portraitFor(combatant)))}" alt="" draggable="false">
        <span class="ndi-side-name">${escapeHTML(name)}</span>
        ${resultBadge}
        ${endedBadge}
        <span class="ndi-side-flags">${delayedFlag}${timingBadge}</span>
        ${isLocallyControlledCombatant(combatant) ? `<span class="ndi-side-token" title="${escapeHTML(t("NDI.Portrait.TokenSelected"))}"><i class="fa-solid fa-crosshairs" aria-hidden="true"></i></span>` : ""}
        ${statusStrip}
      </span>
    </button>
    ${reactionPip}
    ${activationTimer}
    ${actions ? `<span class="ndi-side-actions">${actions}</span>` : ""}
  </article>${companions}${familiarCard}`;
}

function sidebarSectionHTML({ lane, icon, key }, combatants, combat, state, previousSlides) {
  const acting = state.phase === lane;
  let progress = "";
  if (acting && state.lifecycle) {
    const p = lifecycleProgress(state.lifecycle, { combatantIds: groupedProgressIds(combat, state) });
    progress = `<span class="ndi-side-progress">${p.ended}/${p.total}</span>${phaseTimerHTML(state)}`;
  }
  const cards = combatants.length
    ? combatants.map((combatant) => sidebarCardHTML(combatant, lane, state, previousSlides, combat)).join("")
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
  const label = `${t("NDI.Control.NextPhase")}: ${phaseLabel(upcomingPhase(state))}`;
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
  const round = `<span class="ndi-side-round" data-label="${escapeHTML(t("NDI.Sidebar.Round", { round: state.round }))}" title="${escapeHTML(`${t("NDI.Sidebar.Round", { round: state.round })} · ${phaseLabel(state.phase)}`)}">${state.round}</span>`;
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
      buttons.push(sidebarIconButton({ action: "end-turn", icon: "fa-check", label: `${t("NDI.Control.EndTurn")}: ${combatantName(actor)}`, text: t("NDI.Control.EndTurn"), combatantId: actor.id, classes: "is-primary" }));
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

export function sidebarInitiativeStageHTML(combat, combatants, state) {
  const awaiting = combatants.filter(
    (combatant) => combatantPhase(state, combatant.id, combatantSide(combatant)) === PLACEMENTS.PENDING
      && !isFollower(state, combatant.id),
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
      ${sidebarIconButton({ action: "apply-phase", icon: "fa-forward-step", label: `${t("NDI.Control.NextPhase")}: ${phaseLabel(upcomingPhase(state))}` })}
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

export function captureSidebarSnapshot() {
  const root = document.getElementById(SIDEBAR_ID);
  if (!root) return null;
  const slides = new Map();
  root.querySelectorAll(".ndi-side-card[data-combatant-id], .ndi-side-card[data-companion-key]").forEach((card) => {
    slides.set(card.dataset.combatantId ?? card.dataset.companionKey, card.dataset.targetSlide ?? card.dataset.slide);
  });
  return { slides, scrollTop: root.querySelector(".ndi-side-sections")?.scrollTop ?? 0 };
}

/** The player list on screen. Its parts are wider than the element that holds them. */
function playerList() {
  const rects = [...document.querySelectorAll("#players, #players > *")].map((el) => el.getBoundingClientRect()).filter((rect) => rect.width && rect.height);
  if (!rects.length) return undefined;
  const [left, top] = ["left", "top"].map((side) => Math.min(...rects.map((rect) => rect[side])));
  const [right, bottom] = ["right", "bottom"].map((side) => Math.max(...rects.map((rect) => rect[side])));
  return { left, top, right, bottom, width: right - left };
}

/**
 * Move a side bar the user has not dragged clear of NelChat's panel, or back to the middle. A list
 * too long for the space beside the panel gets shorter and scrolls.
 */
export function settleSidebar(root = document.getElementById(SIDEBAR_ID)) {
  if (!root) return;
  if (root.style.transform === "none" || root.matches('[data-nelsuite-placed~="neltempo.sidebar"] *')) {
    root.style.removeProperty("--ndi-side-limit");
    return;
  }
  const list = root.querySelector(".ndi-side-sections");
  const { left, right, height } = root.getBoundingClientRect();
  const panel = document.getElementById("nelchat-panel")?.getBoundingClientRect();
  // A compact layout has no room to spare for a list that lies over the player list.
  const chat = document.body.classList.contains("nelsuite-compact")
    ? columnBlock({ left, right }, panel, playerList())
    : panel;
  // Its height without a limit, worked out from the content so the list keeps its scroll position.
  const rest = height - (list?.offsetHeight ?? 0);
  const full = rest + Math.min(list?.scrollHeight ?? 0, window.innerHeight - 150);
  const limit = list ? sidebarLimit({ left, right, height: full }, chat, window.innerHeight) : null;
  if (limit === null) root.style.removeProperty("--ndi-side-limit");
  else root.style.setProperty("--ndi-side-limit", `${Math.floor(limit - rest)}px`);
  const middle = sidebarMiddle({ left, right, height: limit ?? full }, chat, window.innerHeight);
  root.style.top = middle === null ? "" : `${Math.round(middle)}px`;
}

/** Scroll a list too long for its space to the section that is up now, unless it is all in view. */
export function showActingSection(root) {
  const list = root.querySelector(".ndi-side-sections");
  const section = list?.querySelector(".ndi-side-section.is-acting");
  if (!section || list.scrollHeight <= list.clientHeight) return;
  const seen = list.getBoundingClientRect();
  const box = section.getBoundingClientRect();
  if (box.top < seen.top || box.bottom > seen.bottom) list.scrollTop += box.top - seen.top;
}

export function resetSidebarPosition(root) {
  root.style.top = "";
  root.style.transform = "";
  // Sit just right of Foundry's scene controls (layers + tools columns) when they exist.
  const controls = document.getElementById("scene-controls")?.getBoundingClientRect?.();
  root.style.left = controls && controls.right > 0 && controls.right < window.innerWidth / 3
    ? `${Math.round(controls.right + 10)}px`
    : "";
  settleSidebar(root);
}

export function sidebarDensity(groups) {
  const count = Object.values(groups).reduce((sum, list) => sum + list.length, 0);
  // Shrink cards gently once the column gets long so it fits without scrolling.
  return Math.max(0.62, Math.min(1, 10 / Math.max(count, 1)));
}

export function sidebarInnerHTML(combat, state, groups, slides) {
  const sections = SIDEBAR_LANES
    // The Hazard section only appears in combats that have hazards.
    .filter((meta) => !meta.onlyWhenUsed || groups[meta.lane]?.length || state.phase === meta.lane)
    .map((meta) => sidebarSectionHTML(meta, groups[meta.lane], combat, state, slides))
    .join("");
  return `<div class="ndi-side-grip ndi-drag-handle" title="${escapeHTML(t("NDI.Sidebar.DragHint"))}">
      <i class="fa-solid fa-grip-lines" aria-hidden="true"></i>
    </div>
    <div class="ndi-side-sections">${sections}</div>
    ${sidebarFooterHTML(combat, state)}`;
}

/** Animate each side card from its previous slide position to its new one. */
export function playSidebarSlides(root) {
  const cards = [...root.querySelectorAll(".ndi-side-card[data-target-slide]")];
  if (!cards.some((card) => card.dataset.slide !== card.dataset.targetSlide)) return;
  void root.offsetWidth;
  requestAnimationFrame(() => {
    for (const card of cards) card.dataset.slide = card.dataset.targetSlide;
  });
}
