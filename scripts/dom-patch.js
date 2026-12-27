/**
 * Minimal in-place DOM patching for the dock and side bar.
 *
 * Re-rendering by replacing the whole panel reloaded every portrait image,
 * reset hover/focus and restarted CSS transitions on every hook. Patching the
 * live tree to match freshly rendered markup touches only what changed:
 * an unchanged card keeps its element, image and hover state, and a changed
 * attribute (e.g. a side card's data-slide) animates via CSS as it should.
 *
 * Children are matched by a key (data-combatant-id on cards, otherwise id),
 * falling back to position for unkeyed nodes of the same tag.
 */

export const FALLBACK_PORTRAIT = "icons/svg/mystery-man.svg";

/** Portrait URLs that failed to load this session (so they're not re-requested). */
const failedPortraits = new Set();

export function portraitSrc(url) {
  const value = String(url ?? "");
  return !value || failedPortraits.has(value) ? FALLBACK_PORTRAIT : value;
}

export function markPortraitFailed(url) {
  if (url && url !== FALLBACK_PORTRAIT) failedPortraits.add(String(url));
}

/** Delegated image error handling (error events don't bubble, so capture). */
export function bindPortraitFallback(root) {
  if (!root || root.__ndiPortraitFallback) return;
  root.__ndiPortraitFallback = true;
  root.addEventListener(
    "error",
    (event) => {
      const img = event.target;
      if (!(img instanceof HTMLImageElement)) return;
      const src = img.getAttribute("src");
      if (!src || src === FALLBACK_PORTRAIT) return;
      markPortraitFailed(src);
      img.setAttribute("src", FALLBACK_PORTRAIT);
    },
    true,
  );
  // Full figures are marked, so a style can move in on the face.
  root.addEventListener(
    "load",
    (event) => {
      const img = event.target;
      if (!(img instanceof HTMLImageElement)) return;
      if (img.naturalHeight > img.naturalWidth * 1.3) img.dataset.shape = "tall";
      else delete img.dataset.shape;
    },
    true,
  );
}

function keyOf(node) {
  if (node?.nodeType !== 1) return null;
  const combatantId = node.getAttribute("data-combatant-id");
  // Buttons inside a card also carry the id; only the card itself (<article>) is keyed.
  if (combatantId && node.nodeName === "ARTICLE") return `c:${combatantId}`;
  if (node.id) return `#${node.id}`;
  return null;
}

function sameKind(a, b) {
  return a.nodeType === b.nodeType && a.nodeName === b.nodeName;
}

/** Attributes the live element owns (set by user interaction, not by markup). */
function preservedAttribute(element, name) {
  // An open overflow menu stays open across a patch.
  // Set once the portrait has loaded.
  if (name === "data-shape") return true;
  if (name === "hidden" && element.classList.contains("ndi-overflow-menu")) return true;
  if (name === "aria-expanded" && element.classList.contains("ndi-overflow-toggle")) return true;
  return false;
}

function syncAttributes(from, to) {
  for (const { name } of [...from.attributes]) {
    if (!to.hasAttribute(name) && !preservedAttribute(from, name)) from.removeAttribute(name);
  }
  for (const { name, value } of [...to.attributes]) {
    if (preservedAttribute(from, name)) continue;
    // A portrait that already fell back must not be pointed at the broken URL again.
    if (name === "src" && from instanceof HTMLImageElement && portraitSrc(value) !== value) {
      if (from.getAttribute("src") !== FALLBACK_PORTRAIT) from.setAttribute("src", FALLBACK_PORTRAIT);
      continue;
    }
    if (from.getAttribute(name) !== value) from.setAttribute(name, value);
  }
  // Form state lives in properties, not attributes.
  if (from instanceof HTMLInputElement && from !== document.activeElement) {
    const value = to.getAttribute("value") ?? "";
    if (from.value !== value) from.value = value;
  }
}

function patchNode(from, to) {
  if (!sameKind(from, to)) {
    from.replaceWith(to);
    return;
  }
  if (from.nodeType === 3 || from.nodeType === 8) {
    if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue;
    return;
  }
  if (from.nodeType !== 1) return;
  syncAttributes(from, to);
  patchChildren(from, to);
  if (from instanceof HTMLSelectElement && from !== document.activeElement) {
    const selected = to.querySelector("option[selected]")?.getAttribute("value");
    if (selected != null && from.value !== selected) from.value = selected;
  }
}

export function patchChildren(from, to) {
  const keyed = new Map();
  for (const child of from.childNodes) {
    const key = keyOf(child);
    if (key) keyed.set(key, child);
  }
  let cursor = from.firstChild;
  for (const incoming of [...to.childNodes]) {
    const key = keyOf(incoming);
    let match = null;
    if (key) {
      match = keyed.get(key) ?? null;
      if (match) keyed.delete(key);
    } else if (cursor && !keyOf(cursor) && sameKind(cursor, incoming)) {
      match = cursor;
    }
    if (!match) {
      from.insertBefore(incoming, cursor);
      continue;
    }
    if (match === cursor) cursor = cursor.nextSibling;
    else from.insertBefore(match, cursor);
    patchNode(match, incoming);
  }
  while (cursor) {
    const next = cursor.nextSibling;
    cursor.remove();
    cursor = next;
  }
}

/**
 * Patch `root`'s contents to `html`. Skips all work when the markup is
 * unchanged since the last patch. Returns true when the DOM was touched.
 */
export function patchInnerHTML(root, html) {
  if (root.__ndiHTML === html) return false;
  const template = document.createElement("template");
  template.innerHTML = html;
  patchChildren(root, template.content);
  root.__ndiHTML = html;
  return true;
}
