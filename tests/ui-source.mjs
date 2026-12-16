/**
 * The UI is split across scripts/ui*.js. Source-level tests read them as one
 * text so their expectations don't depend on which file a helper lives in.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const UI_FILES = [
  "scripts/ui.js",
  "scripts/ui-shared.js",
  "scripts/ui-carousel.js",
  "scripts/ui-sidebar.js",
  "scripts/ui-dialogs.js",
  "scripts/ui-prompt.js",
];

export function readUiSource(root) {
  return UI_FILES.map((file) => readFileSync(join(root, file), "utf8")).join("\n");
}
