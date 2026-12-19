// Copies the third-party browser builds into src/vendor so the extension has no runtime network dependencies.
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "src", "vendor");
mkdirSync(out, { recursive: true });

const files = [
  ["node_modules/@mozilla/readability/Readability.js", "Readability.js"],
  ["node_modules/@mozilla/readability/LICENSE.md", "Readability.LICENSE.md"],
  ["node_modules/turndown/lib/turndown.browser.umd.js", "turndown.js"],
  ["node_modules/jszip/dist/jszip.min.js", "jszip.min.js"],
  ["node_modules/jspdf/dist/jspdf.umd.min.js", "jspdf.umd.min.js"],
];
for (const [from, to] of files) {
  copyFileSync(join(root, from), join(out, to));
  console.log(`vendored ${to}`);
}
