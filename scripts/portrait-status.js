/**
 * At-a-glance status on portraits: a slim health bar, condition icons, and a
 * reaction pip.
 *
 * Health: the GM sees exact bars for everyone; players see exact bars for the
 * party and, for enemies, what "Enemy Health for Players" allows (hidden,
 * a vague Unhurt / Hurt / Bloodied / Critical tier, or exact).
 *
 * Reaction: NelTempo's own marker. The owner or GM taps it when the reaction
 * is spent; it comes back when the combatant's phase opens (their start of
 * turn). PF2e itself doesn't track reactions.
 */

import { ENEMY_HEALTH_MODES, MODULE_ID, SETTINGS } from "./constants.js";
import { tr } from "./i18n.js";
import { combatantSide, escapeHTML } from "./utils.js";

export const MAX_CONDITION_ICONS = 4;

export function portraitStatusEnabled() {
  try {
    return game.settings.get(MODULE_ID, SETTINGS.PORTRAIT_STATUS) !== false;
  } catch (_error) {
    return true;
  }
}

export function enemyHealthMode() {
  try {
    const value = game.settings.get(MODULE_ID, SETTINGS.ENEMY_HEALTH);
    return Object.values(ENEMY_HEALTH_MODES).includes(value) ? value : ENEMY_HEALTH_MODES.VAGUE;
  } catch (_error) {
    return ENEMY_HEALTH_MODES.VAGUE;
  }
}

/** Unhurt / Hurt / Bloodied (≤ half) / Critical (≤ quarter) / Down. */
export function healthTier(ratio) {
  if (!Number.isFinite(ratio)) return null;
  if (ratio <= 0) return "down";
  if (ratio <= 0.25) return "critical";
  if (ratio <= 0.5) return "bloodied";
  if (ratio < 1) return "hurt";
  return "unhurt";
}

export function readHitPoints(actor) {
  const hp = actor?.system?.attributes?.hp;
  const value = Number(hp?.value);
  const max = Number(hp?.max);
  if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0) return null;
  const temp = Math.max(0, Number(hp?.temp) || 0);
  return { value: Math.max(0, value), max, temp, ratio: Math.max(0, Math.min(1, value / max)) };
}

/**
 * What this viewer may see of a combatant's health.
 * @returns {{mode:"exact"|"vague", ratio:number, tier:string, value?:number, max?:number, temp?:number}|null}
 */
export function healthView(combatant, { isGM = Boolean(globalThis.game?.user?.isGM), enemyMode = enemyHealthMode() } = {}) {
  const hp = readHitPoints(combatant?.actor);
  if (!hp) return null;
  const tier = healthTier(hp.ratio);
  const party = combatantSide(combatant) === "party";
  if (isGM || party || enemyMode === ENEMY_HEALTH_MODES.EXACT) {
    return { mode: "exact", ratio: hp.ratio, tier, value: hp.value, max: hp.max, temp: hp.temp };
  }
  if (enemyMode === ENEMY_HEALTH_MODES.VAGUE) {
    // Snap the bar to the tier so its length leaks no more than the label.
    const snapped = { unhurt: 1, hurt: 0.75, bloodied: 0.5, critical: 0.25, down: 0 }[tier];
    return { mode: "vague", ratio: snapped, tier };
  }
  return null;
}

export function healthTierLabel(tier) {
  const fallback = { unhurt: "Unhurt", hurt: "Hurt", bloodied: "Bloodied", critical: "Critical", down: "Down" }[tier] ?? "";
  return tr(`NDI.Health.${tier.charAt(0).toUpperCase()}${tier.slice(1)}`, fallback);
}

/** Active PF2e conditions as {name, img, value}, most recent first. */
export function readConditions(actor) {
  const source = actor?.conditions?.active ?? (Array.isArray(actor?.conditions) ? actor.conditions : null);
  if (!source) return [];
  const list = [];
  for (const condition of source) {
    if (!condition?.img) continue;
    const value = Number(condition.value);
    list.push({ name: String(condition.name ?? ""), img: String(condition.img), value: Number.isFinite(value) && value > 0 ? value : null });
  }
  return list;
}

export function healthBarHTML(view) {
  if (!view) return "";
  const percent = Math.round(view.ratio * 100);
  const title = view.mode === "exact"
    ? tr("NDI.Health.Exact", `${view.value}/${view.max} HP`, { value: view.value, max: view.max })
      + (view.temp ? ` (+${view.temp})` : "")
    : healthTierLabel(view.tier);
  return `<span class="ndi-health is-${view.tier} is-${view.mode}" title="${escapeHTML(title)}" role="meter" aria-label="${escapeHTML(title)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}">
      <span class="ndi-health-fill" style="width:${percent}%"></span>${view.temp ? '<span class="ndi-health-temp"></span>' : ""}
    </span>`;
}

export function conditionIconsHTML(conditions, limit = MAX_CONDITION_ICONS) {
  if (!conditions.length) return "";
  const shown = conditions.slice(0, limit);
  const extra = conditions.length - shown.length;
  const icons = shown.map((c) => {
    const label = c.value ? `${c.name} ${c.value}` : c.name;
    return `<span class="ndi-condition" title="${escapeHTML(label)}"><img src="${escapeHTML(c.img)}" alt="${escapeHTML(label)}" draggable="false">${c.value ? `<b>${c.value}</b>` : ""}</span>`;
  }).join("");
  const more = extra > 0
    ? `<span class="ndi-condition is-more" title="${escapeHTML(conditions.slice(limit).map((c) => c.name).join(", "))}">+${extra}</span>`
    : "";
  return `<span class="ndi-conditions">${icons}${more}</span>`;
}

export function reactionUsed(state, combatantId) {
  return Boolean(state?.reactionsUsed?.[combatantId]);
}

/** The reaction pip; a button for the owner/GM, a plain marker for everyone else. */
export function reactionPipHTML(combatant, state, { canToggle = false } = {}) {
  const used = reactionUsed(state, combatant.id);
  const label = used
    ? tr("NDI.Reaction.Used", "Reaction used")
    : tr("NDI.Reaction.Ready", "Reaction ready");
  const hint = canToggle ? `${label} — ${tr("NDI.Reaction.Toggle", "click to toggle")}` : label;
  const icon = `<i class="fa-solid fa-reply" aria-hidden="true"></i>`;
  const classes = `ndi-reaction-pip${used ? " is-used" : ""}`;
  return canToggle
    ? `<button type="button" class="${classes}" data-action="toggle-reaction" data-combatant-id="${combatant.id}" title="${escapeHTML(hint)}" aria-label="${escapeHTML(hint)}" aria-pressed="${used}">${icon}</button>`
    : `<span class="${classes}" title="${escapeHTML(label)}" aria-label="${escapeHTML(label)}">${icon}</span>`;
}

/** Health bar + condition icons for inside a portrait frame. */
export function portraitStatusStripHTML(combatant, options = {}) {
  const health = healthBarHTML(healthView(combatant, options));
  const conditions = conditionIconsHTML(readConditions(combatant?.actor));
  if (!health && !conditions) return "";
  return `<span class="ndi-status-strip">${conditions}${health}</span>`;
}
