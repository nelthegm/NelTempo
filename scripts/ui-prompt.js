/**
 * Initiative Check prompt shown to players (and to the GM for unowned PCs).
 */
import { MODULE_ID, REQUESTS, SETTINGS } from "./constants.js";
import { requestAction } from "./controller.js";
import { rollDynamicInitiative } from "./initiative.js";
import { PLACEMENTS } from "./placement-editor.js";
import {
  PHASES,
  combatantPhase,
  phaseForResult,
  resultForCurrentRound,
} from "./state.js";
import {
  activePlayerOwners,
  combatantSide,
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
  explorationSkillFor,
  userCanOwnCombatant,
} from "./utils.js";
import { MODAL_CLASS, phaseLabel, t } from "./ui-shared.js";
import { isFollower } from "./groups.js";

export const openPromptIds = new Set();

function showNextPrompt() {
  if ([...document.querySelectorAll(`.${MODAL_CLASS}`)].some((modal) => modal.dataset.queued !== "true")) return;
  const next = document.querySelector(`.${MODAL_CLASS}[data-queued="true"]`);
  if (next) { next.dataset.queued = "false"; next.style.display = ""; }
}

function closePrompt(modal, showNext = true) {
  if (!modal) return;
  openPromptIds.delete(modal.dataset.promptKey);
  modal.remove();
  if (showNext) showNextPrompt();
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
  // Round 1: say why the skill was picked ("Avoiding Notice → Stealth").
  const exploration = explorationSkillFor(combatant, { ...state, round: effectiveRound });
  const explorationHint = exploration && exploration.skill === suggestedSkillFor(combatant, { ...state, round: effectiveRound })
    ? `<p class="ndi-modal-hint"><i class="fa-solid fa-person-walking" aria-hidden="true"></i> ${escapeHTML(t("NDI.Prompt.ExplorationHint", { activity: exploration.activity, skill: choices.find((c) => c.slug === exploration.skill)?.label ?? exploration.skill }))}</p>`
    : "";
  const options = choices
    .map((choice) => `<option value="${escapeHTML(choice.slug)}" ${choice.slug === selected ? "selected" : ""}>${escapeHTML(choice.label)}${choice.mod == null ? "" : ` (${choice.mod >= 0 ? "+" : ""}${choice.mod})`}</option>`)
    .join("");
  const modal = document.createElement("div");
  modal.className = `${MODAL_CLASS} ndi-modal-backdrop`;
  modal.dataset.promptKey = promptKey;
  if (document.querySelector(`.${MODAL_CLASS}`)) {
    modal.dataset.queued = "true";
    modal.style.display = "none";
  }
  modal.innerHTML = `<form class="ndi-modal-card">
      <header><i class="fa-solid fa-dice-d20"></i> ${escapeHTML(t("NDI.Prompt.Title"))}</header>
      <img src="${escapeHTML(portraitFor(combatant))}" alt="${escapeHTML(combatantName(combatant))}">
      <h3>${escapeHTML(combatantName(combatant))}</h3>
      <p>${t("NDI.Prompt.RoundDC", { round: Number(effectiveRound), dc: `<strong class="ndi-prompt-dc">${Number(effectiveDC)}</strong>` })}</p>
      <label>${escapeHTML(t("NDI.Prompt.Skill"))}
        <select name="skill">${options}</select>
      </label>
      ${explorationHint}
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
    closePrompt(modal, false);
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
        fromExploration: Boolean(exploration && result.skill === exploration.skill),
      });
    } catch (error) {
      console.error(`${MODULE_ID} | Initiative prompt failed`, error);
      ui.notifications.error(error.message ?? t("NDI.Prompt.RollFailed"));
      void openInitiativePrompt(combatantId, reopenData);
    } finally {
      showNextPrompt();
    }
  });
}

export function updateOpenPromptDC(dc) {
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
          !isFollower(state, combatant.id) &&
          activePlayerOwners(combatant).length === 0,
      )
    : ownedPartyCombatants(combat, game.user);

  if (!game.settings.get(MODULE_ID, SETTINGS.AUTO_OPEN_PROMPTS)) return;
  for (const combatant of combatants) void openInitiativePrompt(combatant.id, prompt);
}
