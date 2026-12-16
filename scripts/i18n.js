/**
 * Translation helper usable from pure modules (and in node tests, where
 * `game` is absent): returns the localized string, or the English fallback
 * when the key is missing or Foundry isn't loaded. `{name}` placeholders in
 * the fallback are filled from `data`.
 */
function fill(template, data) {
  if (!data) return template;
  return String(template).replace(/\{(\w+)\}/g, (match, key) => (key in data ? String(data[key]) : match));
}

export function tr(key, fallback, data = null) {
  const i18n = globalThis.game?.i18n;
  if (i18n?.has?.(key)) return data ? i18n.format(key, data) : i18n.localize(key);
  return fill(fallback ?? key, data);
}
