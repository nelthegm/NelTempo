import { MODULE_ID, PHASE_BAR_LAYOUTS, SETTINGS } from "./constants.js";

/**
 * Where the middle of an unmoved side bar goes. Null means the usual place, the middle of the
 * screen; otherwise the nearest height that keeps it clear of NelChat's panel.
 */
export function sidebarMiddle(box, chat, viewHeight, { gap = 8, topEdge = 56 } = {}) {
  const middle = viewHeight / 2;
  const half = box.height / 2;
  const beside = !(chat?.width > 0) || chat.right <= box.left || chat.left >= box.right;
  if (beside || chat.top >= middle + half + gap || chat.bottom + gap <= middle - half) return null;
  const above = chat.top - gap - half;
  const below = chat.bottom + gap + half;
  if (above >= topEdge + half) return above;
  return below + half <= viewHeight - gap ? below : topEdge + half;
}

/**
 * What stands in the side bar's column: NelChat's panel, the player list below it, or both as one
 * block when the list could not stand between them.
 */
export function columnBlock(box, chat, players, { apart = 90 } = {}) {
  const [upper, lower] = [chat, players].map((rect) => (rect?.width > 0 && rect.right > box.left && rect.left < box.right ? rect : null));
  if (!upper || !lower || upper.bottom + apart < lower.top) return upper ?? lower ?? undefined;
  const [left, top] = ["left", "top"].map((side) => Math.min(upper[side], lower[side]));
  const [right, bottom] = ["right", "bottom"].map((side) => Math.max(upper[side], lower[side]));
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

/**
 * How tall an unmoved side bar may be when it is too tall to fit clear of NelChat's panel. Null
 * means no limit: it fits somewhere, or what is left beside the panel is too little to be of use.
 */
export function sidebarLimit(box, chat, viewHeight, { gap = 8, topEdge = 56, least = 220 } = {}) {
  if (!(chat?.width > 0) || chat.right <= box.left || chat.left >= box.right) return null;
  const above = chat.top - gap - topEdge;
  const below = viewHeight - gap - (chat.bottom + gap);
  const room = Math.max(above, below);
  if (box.height <= room || room < least) return null;
  // A panel far enough down (or up) leaves the middle of the screen free.
  const clear = chat.top >= (viewHeight + box.height) / 2 + gap || chat.bottom + gap <= (viewHeight - box.height) / 2;
  return clear ? null : room;
}

/** Round to nearest step within [min, max]. */
export function clampScalePercent(value, { min = 50, max = 100, step = 5, fallback = 100 } = {}) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  const clamped = Math.min(max, Math.max(min, number));
  const steps = Math.round((clamped - min) / step);
  return Math.min(max, Math.max(min, min + steps * step));
}

export function clampPortraitScalePercent(value) {
  return clampScalePercent(value, { min: 50, max: 100, step: 5, fallback: 100 });
}

export function clampPhaseBarScalePercent(value) {
  return clampScalePercent(value, { min: 60, max: 100, step: 10, fallback: 100 });
}

/**
 * Resolve Auto/Compact/Full into Compact or Full.
 * Auto prefers Compact when the phase-bar scale is reduced or horizontal space is tight.
 */
export function resolvePhaseBarLayout(setting, phaseBarScalePercent, viewportWidth = 1280) {
  const requested = String(setting || PHASE_BAR_LAYOUTS.AUTO);
  if (requested === PHASE_BAR_LAYOUTS.COMPACT) return PHASE_BAR_LAYOUTS.COMPACT;
  if (requested === PHASE_BAR_LAYOUTS.FULL) return PHASE_BAR_LAYOUTS.FULL;
  const scale = clampPhaseBarScalePercent(phaseBarScalePercent);
  if (scale < 100) return PHASE_BAR_LAYOUTS.COMPACT;
  const width = Number(viewportWidth);
  if (Number.isFinite(width) && width < 1280) return PHASE_BAR_LAYOUTS.COMPACT;
  return PHASE_BAR_LAYOUTS.FULL;
}

/**
 * One-shot client migration: copy legacy INTERFACE_SCALE into portrait/phase scales.
 * Does not delete the legacy key. Safe to call multiple times.
 */
export async function migrateLegacyInterfaceScale({
  getSetting = (key) => game.settings.get(MODULE_ID, key),
  setSetting = (key, value) => game.settings.set(MODULE_ID, key, value),
} = {}) {
  let migrated = false;
  try {
    migrated = Boolean(getSetting(SETTINGS.INTERFACE_SCALE_MIGRATED));
  } catch (_error) {
    migrated = false;
  }
  if (migrated) {
    return { migrated: false, reason: "already-migrated" };
  }

  let legacy = 100;
  try {
    legacy = clampPortraitScalePercent(getSetting(SETTINGS.INTERFACE_SCALE));
  } catch (_error) {
    legacy = 100;
  }

  await setSetting(SETTINGS.PORTRAIT_SCALE, legacy);
  await setSetting(SETTINGS.PHASE_BAR_SCALE, clampPhaseBarScalePercent(Math.max(60, legacy)));
  await setSetting(SETTINGS.INTERFACE_SCALE_MIGRATED, true);
  return { migrated: true, legacy };
}

export function currentPortraitScalePercent() {
  try {
    return clampPortraitScalePercent(game.settings.get(MODULE_ID, SETTINGS.PORTRAIT_SCALE));
  } catch (_error) {
    try {
      return clampPortraitScalePercent(game.settings.get(MODULE_ID, SETTINGS.INTERFACE_SCALE));
    } catch (_inner) {
      return 100;
    }
  }
}

export function currentPhaseBarScalePercent() {
  try {
    return clampPhaseBarScalePercent(game.settings.get(MODULE_ID, SETTINGS.PHASE_BAR_SCALE));
  } catch (_error) {
    try {
      return clampPhaseBarScalePercent(Math.max(60, game.settings.get(MODULE_ID, SETTINGS.INTERFACE_SCALE)));
    } catch (_inner) {
      return 100;
    }
  }
}

export function currentPhaseBarLayoutSetting() {
  try {
    const value = game.settings.get(MODULE_ID, SETTINGS.PHASE_BAR_LAYOUT);
    if (Object.values(PHASE_BAR_LAYOUTS).includes(value)) return value;
  } catch (_error) {
    /* fall through */
  }
  return PHASE_BAR_LAYOUTS.AUTO;
}

export function resolvedPhaseBarLayoutNow() {
  let width = 1280;
  try {
    width = window.innerWidth;
  } catch (_error) {
    width = 1280;
  }
  return resolvePhaseBarLayout(
    currentPhaseBarLayoutSetting(),
    currentPhaseBarScalePercent(),
    width,
  );
}

/** True when focus is in a text-entry context that should ignore End Turn keybinding. */
export function isTextEntryTarget(target) {
  if (!target || typeof target !== "object") return false;
  const el = target.nodeType === 1 ? target : target.parentElement ?? target;
  if (!el) return false;
  const tag = String(el.tagName ?? "").toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") return true;
  if (el.isContentEditable) return true;
  if (typeof el.closest === "function") {
    if (el.closest("input, textarea, select, [contenteditable='true'], .ProseMirror, .cm-editor, .tox-edit-area, .dialog, .window-app form, .application form")) {
      return true;
    }
  }
  return false;
}
