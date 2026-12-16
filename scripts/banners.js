/**
 * Phase banners: a brief full-width splash ("VANGUARD", "ENEMY PHASE") when a
 * phase starts. Purely presentational and local to each client.
 */

import { MODULE_ID, SETTINGS } from "./constants.js";
import { NELTEMPO_EVENTS } from "./events.js";
import { escapeHTML } from "./utils.js";

export const BANNER_ID = "ndi-phase-banner";
/** Phases that start within this window replace each other (auto-advance skipping empty phases). */
export const BANNER_SETTLE_MS = 220;
export const BANNER_DURATION_MS = 1900;

const t = (key, fallback, data) => {
  const i18n = globalThis.game?.i18n;
  if (!i18n?.has?.(key)) return fallback;
  return data ? i18n.format(key, data) : i18n.localize(key);
};

/** Text for a phase banner. */
export function bannerContent({ phase, round }) {
  const titles = {
    initiative: t("NDI.Banner.Initiative", "Initiative"),
    vanguard: t("NDI.Banner.Vanguard", "Vanguard"),
    enemy: t("NDI.Banner.Enemy", "Enemy Phase"),
    rearguard: t("NDI.Banner.Rearguard", "Rearguard"),
    hazard: t("NDI.Banner.Hazard", "Hazards"),
  };
  if (!titles[phase]) return null;
  return {
    phase,
    title: titles[phase],
    caption: t("NDI.Banner.Round", `Round ${round}`, { round }),
  };
}

export function bannerHTML(content) {
  return `<div class="ndi-banner-band is-${content.phase}">
    <span class="ndi-banner-caption">${escapeHTML(content.caption)}</span>
    <span class="ndi-banner-title">${escapeHTML(content.title)}</span>
  </div>`;
}

function bannersEnabled() {
  try {
    return game.settings.get(MODULE_ID, SETTINGS.PHASE_BANNERS) !== false;
  } catch (_error) {
    return true;
  }
}

let pending = null;
let hideTimer = null;

export function showPhaseBanner(content) {
  if (!content || typeof document === "undefined") return;
  document.getElementById(BANNER_ID)?.remove();
  const el = document.createElement("div");
  el.id = BANNER_ID;
  el.setAttribute("role", "status");
  el.setAttribute("aria-live", "polite");
  el.innerHTML = bannerHTML(content);
  document.body.append(el);
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => el.remove(), BANNER_DURATION_MS);
}

function onPhaseStarted(payload) {
  if (!bannersEnabled()) return;
  const content = bannerContent(payload ?? {});
  if (!content) return;
  // Wait a moment: if auto-advance skips straight past this phase, only the last one shows.
  clearTimeout(pending);
  pending = setTimeout(() => showPhaseBanner(content), BANNER_SETTLE_MS);
}

function onCombatEnded() {
  clearTimeout(pending);
  clearTimeout(hideTimer);
  document.getElementById(BANNER_ID)?.remove();
}

export function registerPhaseBanners() {
  Hooks.on(NELTEMPO_EVENTS.PHASE_STARTED, onPhaseStarted);
  Hooks.on(NELTEMPO_EVENTS.COMBAT_ENDED, onCombatEnded);
}
