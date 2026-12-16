/**
 * GM dialogs and launcher: phase guard, lifecycle inspector, combatant controls,
 * placement editor and countdown editor.
 */
import { REQUESTS } from "./constants.js";
import { chooseNelTempoAction, confirmNelTempoAction } from "./confirmation.js";
import { getCombatantControlsProjection, getPlacementEditorProjection, requestAction } from "./controller.js";
import { formatCountdownDisplay, sanitizeCountdown } from "./countdown.js";
import { endCandidates, isLifecyclePhase, lifecycleProgress } from "./lifecycle.js";
import { LINK_KINDS, followersOf, linkFor } from "./groups.js";
import { PLACEMENT_MODES, PLACEMENTS } from "./placement-editor.js";
import { PHASES, resultForCurrentRound } from "./state.js";
import { sourceLinkedInspection } from "./source-linked-timing.js";
import {
  combatantSide,
  escapeHTML,
  getCombat,
  getCombatant,
  getState,
  displayCombatantName as combatantName,
} from "./utils.js";
import {
  LAUNCHER_ID,
  displayCombatantIds,
  mountInterfaceElement,
  phaseLabel,
  placementPhaseLabel,
  t,
} from "./ui-shared.js";

export async function confirmEndCombat() {
  return confirmNelTempoAction({
    title: t("NDI.Title"),
    content: `${t("NDI.Control.End")}?`,
    diagnostic: "end-combat",
  });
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
export async function incompletePhaseGuardDialog(combat, state) {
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

/** GM "Group" section: companion links for the party, squads for enemies. */
function groupSectionHTML(combat, combatant, actionButton) {
  const state = getState(combat);
  if (!state) return "";
  const link = linkFor(state, combatant.id);
  const side = combatantSide(combatant);
  const buttons = [];
  if (link) {
    buttons.push(actionButton(
      "group-unlink",
      link.kind === LINK_KINDS.SQUAD ? t("NDI.Group.LeaveSquad") : t("NDI.Group.Detach"),
      true,
    ));
  } else if (side === "party") {
    const masters = [...combat.combatants].filter((candidate) =>
      candidate.id !== combatant.id && combatantSide(candidate) === "party" && !linkFor(state, candidate.id));
    if (masters.length) {
      const options = masters.map((master) => `<option value="${escapeHTML(master.id)}">${escapeHTML(combatantName(master))}</option>`).join("");
      buttons.push(`<label class="ndi-field">${escapeHTML(t("NDI.Group.CompanionOf"))} <select data-group-master>${options}</select></label>`);
      buttons.push(actionButton("group-companion", t("NDI.Group.LinkCompanion"), true));
    }
  } else {
    buttons.push(actionButton("group-squad", t("NDI.Group.SquadSelected"), true, t("NDI.Group.SquadSelectedHint")));
    const squad = followersOf(state, combatant.id, LINK_KINDS.SQUAD);
    if (squad.length) {
      buttons.push(actionButton("group-unlink", t("NDI.Group.LeaveSquad"), true));
      buttons.push(actionButton("group-split", t("NDI.Group.SplitSquad"), true));
    }
  }
  if (!buttons.length) return "";
  const hint = isLifecyclePhase(state.phase) ? `<p class="ndi-modal-help">${escapeHTML(t("NDI.Group.MidPhaseHint"))}</p>` : "";
  return `<section><h3>${escapeHTML(t("NDI.Group.Title"))}</h3><div class="ndi-control-grid">${buttons.join("")}</div>${hint}</section>`;
}

async function runGroupControl(action, combatantId, root) {
  const combat = getCombat();
  if (action === "group-companion") {
    const leaderId = root?.querySelector?.("[data-group-master]")?.value;
    if (leaderId) await requestAction(REQUESTS.GROUP_COMPANION, { combatantId, leaderId });
    return;
  }
  if (action === "group-squad") {
    const selected = (globalThis.canvas?.tokens?.controlled ?? [])
      .map((token) => token.combatant?.id ?? [...combat.combatants].find((c) => c.tokenId === token.id)?.id)
      .filter(Boolean);
    await requestAction(REQUESTS.GROUP_SQUAD, { combatantIds: [combatantId, ...selected], leaderId: combatantId });
    return;
  }
  const type = { "group-unlink": REQUESTS.GROUP_UNLINK, "group-split": REQUESTS.GROUP_SPLIT }[action];
  if (type) await requestAction(type, { combatantId });
}

export async function openCombatantControls(combatantId) {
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
      ${placementButton(PLACEMENTS.HAZARD, t("NDI.Controls.MoveHazard"))}
      ${placementButton(PLACEMENTS.PENDING, t("NDI.Controls.ResetAwaiting"), life.resetAwaiting)}
      ${actionButton("edit-initiative", t("NDI.Controls.EditInitiative"), true)}
    </div></section>
    ${groupSectionHTML(combat, combatant, actionButton)}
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
          if (action.startsWith("group-")) {
            dialog.close?.();
            await runGroupControl(action, combatantId, root);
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

export async function openPlacementEditor(combatantId) {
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

export function createLauncher() {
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

export async function openCountdownEditor(state) {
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
