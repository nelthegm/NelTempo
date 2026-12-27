/**
 * NelTempo UI entry: event binding, render/patch orchestration and teardown.
 * Layout markup lives in ui-carousel.js / ui-sidebar.js; dialogs in ui-dialogs.js;
 * the Initiative Check prompt in ui-prompt.js; shared helpers in ui-shared.js.
 */
import {
  DOCK_LAYOUTS,
  MODULE_ID,
  REQUESTS,
  SETTINGS,
} from "./constants.js";
import { confirmNelTempoAction } from "./confirmation.js";
import { requestAction } from "./controller.js";
import { isLifecyclePhase, lifecycleProgress, phaseAdvanceReady } from "./lifecycle.js";
import { shouldGuardIncompletePhase } from "./controller.js";
import { activateCombatantPortrait, panToCombatant } from "./portrait-activation.js";
import { bindPortraitFallback, patchInnerHTML } from "./dom-patch.js";
import {
  currentPhaseBarScalePercent,
  currentPortraitScalePercent,
  isTextEntryTarget,
  resolvedPhaseBarLayoutNow,
} from "./presentation.js";
import { PHASES } from "./state.js";
import { LINK_KINDS, followersOf, leaderOf } from "./groups.js";
import {
  currentPortraitSize,
  getCombat,
  getCombatant,
  getState,
} from "./utils.js";
import { bottomBarHTML, portraitStageHTML } from "./ui-carousel.js";
import {
  confirmEndCombat,
  createLauncher,
  incompletePhaseGuardDialog,
  openCombatantControls,
  openCountdownEditor,
  openPlacementEditor,
} from "./ui-dialogs.js";
import { openInitiativePrompt, openPromptIds, updateOpenPromptDC } from "./ui-prompt.js";
import {
  DOCK_ID,
  LAUNCHER_ID,
  MODAL_CLASS,
  PORTRAIT_CARD_SELECTOR,
  SIDEBAR_DRAG_KEY,
  SIDEBAR_ID,
  canUserClaim,
  currentDockLayout,
  displayCombatantIds,
  eligibleOwnedEndTurnCombatants,
  enableDrag,
  isTurnFinished,
  mountInterfaceElement,
  phaseCombatants,
  restoreDockPosition,
  upcomingPhase,
  fitToCanvasArea,
  stopActivationTimerTicker,
  syncActivationTimerTicker,
  syncRootAttributes,
  t,
} from "./ui-shared.js";
import {
  captureSidebarSnapshot,
  playSidebarSlides,
  resetSidebarPosition,
  settleSidebar,
  showActingSection,
  sidebarDensity,
  sidebarInitiativeStageHTML,
  sidebarInnerHTML,
  sidebarLaneGroups,
} from "./ui-sidebar.js";

export { beginNelTempoWithOptionalCountdown } from "./ui-dialogs.js";
export { openInitiativePrompt, handleInitiativePrompt } from "./ui-prompt.js";
export { settleSidebar } from "./ui-sidebar.js";
export { stopActivationTimerTicker, activationTimerTickerRunningForTests, resolveDockLayout, currentDockLayout } from "./ui-shared.js";

let overflowMenuCloser = null;
let canvasAreaWatcher = false;

/** Keep the dock fitted to the map area when the window or Foundry's sidebar changes. */
/** A familiar's token on the current scene (familiars aren't combatants in PF2e). */
function familiarToken(actorId) {
  const actor = game.actors?.get?.(actorId);
  return actor?.getActiveTokens?.(false, false)?.[0] ?? null;
}

async function panToActorToken(actorId) {
  const token = familiarToken(actorId);
  if (!token || (!game.user.isGM && !token.visible)) return;
  const center = token.center ?? { x: token.x, y: token.y };
  try {
    await canvas.animatePan({ x: center.x, y: center.y, duration: 350 });
  } catch (_error) {
    // Panning is a nicety.
  }
}

/** GM clicking a squad card selects every member's token, ready to move them. */
function selectSquadTokens(combat, state, combatantId) {
  if (!game.user.isGM || !state) return;
  const leader = leaderOf(state, combatantId);
  const members = followersOf(state, leader, LINK_KINDS.SQUAD);
  if (!members.length) return;
  for (const id of [leader, ...members]) {
    const combatant = combat?.combatants?.get?.(id);
    const token = combatant?.token?.object ?? globalThis.canvas?.tokens?.get?.(combatant?.tokenId);
    try {
      token?.control?.({ releaseOthers: false });
    } catch (_error) {
      // A token on another scene can't be selected; the rest still are.
    }
  }
}

function watchCanvasArea() {
  if (canvasAreaWatcher) return;
  canvasAreaWatcher = true;
  const refit = () => requestAnimationFrame(() => fitToCanvasArea(document.getElementById(DOCK_ID)));
  window.addEventListener("resize", refit);
  Hooks.on("collapseSidebar", refit);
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
    const familiarCard = event.target.closest(".ndi-side-card[data-familiar-actor-id]");
    if (familiarCard) {
      event.preventDefault();
      event.stopPropagation();
      void panToActorToken(familiarCard.dataset.familiarActorId);
      return;
    }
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
        selectSquadTokens(combat, state, combatantId);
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
      case "activate-familiar": {
        const token = familiarToken(target.dataset.actorId);
        if (token?.isOwner) token.control({ releaseOthers: true });
        break;
      }
      case "group-identical":
        if (game.user.isGM) await requestAction(REQUESTS.GROUP_IDENTICAL);
        break;
      case "apply-phase":
      case "advance-phase": {
        const phase = upcomingPhase(state, combat);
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
      case "toggle-reaction":
        event.stopPropagation();
        await requestAction(REQUESTS.REACTION_TOGGLE, { combatantId });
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

function mountSidebar(combat, state, snapshot, existing = null) {
  const groups = sidebarLaneGroups(combat, state);
  const root = existing ?? document.createElement("section");
  const newPhase = existing ? existing.dataset.phase !== state.phase : !snapshot;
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
  }
  settleSidebar(root);
  if (!existing && snapshot?.scrollTop) root.querySelector(".ndi-side-sections").scrollTop = snapshot.scrollTop;
  if (newPhase) showActingSection(root);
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
    watchCanvasArea();
  }
  fitToCanvasArea(root);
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

let trackerHidden = false;

export function syncNativeCombatTracker(active) {
  // Called on every selection and actor change: outside NelTempo combats there is nothing to undo.
  if (!active && !trackerHidden) return;
  trackerHidden = active;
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
