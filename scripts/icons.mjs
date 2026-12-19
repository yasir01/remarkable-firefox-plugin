// Renders src/icons/icon.svg to PNGs. PNG icons show reliably in toolbars and system notifications on
// both Windows and macOS (macOS notifications don't reliably show SVG).
import { readFileSync, writeFileSync } from "node:fs";
import { Resvg } from "@resvg/resvg-js";

const svg = readFileSync(new URL("../src/icons/icon.svg", import.meta.url));
for (const size of [16, 24, 32, 48, 64, 96, 128]) {
  const png = new Resvg(svg, { fitTo: { mode: "width", value: size } }).render().asPng();
  writeFileSync(new URL(`../src/icons/icon-${size}.png`, import.meta.url), png);
  console.log(`icon-${size}.png`);
}
