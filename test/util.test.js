import { test } from "node:test";
import assert from "node:assert/strict";
import { sanitizeFileName, sanitizeRelativeFolder, clipFolderName, parseTags, frontMatter, resolveFormat, escapeXml } from "../src/lib/util.js";

test("sanitizeFileName removes characters Windows rejects", () => {
  assert.equal(sanitizeFileName('A/B: "C" <d>?*|'), "A B C d");
  assert.equal(sanitizeFileName("  trailing dots... "), "trailing dots");
  assert.equal(sanitizeFileName(""), "Untitled");
  assert.equal(sanitizeFileName("CON"), "_CON");
  assert.equal(sanitizeFileName(".hidden name"), "hidden name"); // macOS would hide it
  assert.equal(sanitizeFileName("a:b"), "a b"); // macOS Finder shows ":" as "/"
  assert.equal(sanitizeFileName("x".repeat(200)).length, 80);
});

test("sanitizeRelativeFolder never escapes Downloads", () => {
  assert.equal(sanitizeRelativeFolder("../../Windows"), "Windows");
  assert.equal(sanitizeRelativeFolder("notes\\raw"), "notes/raw");
  assert.equal(sanitizeRelativeFolder(""), "raw");
  assert.equal(sanitizeRelativeFolder("/raw/"), "raw");
});

test("clipFolderName has date, time and title", () => {
  assert.equal(clipFolderName("Hello: world", new Date(2026, 11, 19, 9, 5)), "2026-12-19 0905 Hello world");
});

test("parseTags splits and dedupes", () => {
  assert.deepEqual(parseTags("#ai, research  ai,notes"), ["ai", "research", "notes"]);
  assert.deepEqual(parseTags(""), []);
});

test("frontMatter writes Obsidian properties and quotes risky values", () => {
  const fm = frontMatter({ title: "A: B", source: "https://x.y/z", tags: ["a", "b"], empty: "", list: [] });
  assert.equal(fm, '---\ntitle: "A: B"\nsource: "https://x.y/z"\ntags:\n  - a\n  - b\n---\n');
});

test("resolveFormat: screenshots are PDF, auto text is EPUB", () => {
  assert.equal(resolveFormat("fullpage", "epub"), "pdf");
  assert.equal(resolveFormat("visible", "auto"), "pdf");
  assert.equal(resolveFormat("article", "auto"), "epub");
  assert.equal(resolveFormat("selection", "pdf"), "pdf");
});

test("escapeXml", () => {
  assert.equal(escapeXml(`<a href="x">&'</a>`), "&lt;a href=&quot;x&quot;&gt;&amp;&apos;&lt;/a&gt;");
});

import { isOwnExtensionPage } from "../src/lib/util.js";

test("isOwnExtensionPage accepts the options page open in a tab, refuses content scripts", () => {
  const id = "clipper@x";
  const origin = "moz-extension://abc/";
  // Options page opened with open_in_tab: Firefox sets sender.tab — this is what broke pairing.
  assert.equal(isOwnExtensionPage({ id, url: "moz-extension://abc/options/options.html", tab: { id: 3 } }, id, origin), true);
  assert.equal(isOwnExtensionPage({ id, url: "moz-extension://abc/popup/popup.html" }, id, origin), true);
  assert.equal(isOwnExtensionPage({ id, url: "https://evil.test/", tab: { id: 3 } }, id, origin), false);
  assert.equal(isOwnExtensionPage({ id: "other", url: "moz-extension://abc/x.html" }, id, origin), false);
  assert.equal(isOwnExtensionPage(undefined, id, origin), false);
});

import { shortcutFromKey, shortcutLabel } from "../src/lib/util.js";

test("shortcutFromKey builds Firefox shortcut strings", () => {
  const k = (code, mods = {}) => ({ code, key: "x", ...mods });
  assert.deepEqual(shortcutFromKey(k("KeyK", { ctrlKey: true, shiftKey: true }), "win"), { shortcut: "Ctrl+Shift+K" });
  assert.deepEqual(shortcutFromKey(k("Digit5", { altKey: true }), "win"), { shortcut: "Alt+5" });
  assert.deepEqual(shortcutFromKey(k("ArrowUp", { ctrlKey: true, altKey: true }), "win"), { shortcut: "Ctrl+Alt+Up" });
  // Mac: Command and Control are different modifiers; Option gives odd e.key values but code is the physical key
  assert.deepEqual(shortcutFromKey({ code: "KeyK", key: "˚", metaKey: true, shiftKey: true }, "mac"), { shortcut: "Command+Shift+K" });
  assert.deepEqual(shortcutFromKey(k("KeyK", { ctrlKey: true, altKey: true }), "mac"), { shortcut: "Alt+MacCtrl+K" });
  assert.ok(shortcutFromKey(k("KeyK", { shiftKey: true }), "win").error, "needs Ctrl or Alt");
  assert.ok(shortcutFromKey(k("Backquote", { ctrlKey: true }), "win").error, "unsupported key");
  assert.ok(shortcutFromKey({ code: "ShiftLeft", key: "Shift", shiftKey: true }, "win").pending);
});

test("shortcutLabel shows Mac symbols", () => {
  assert.equal(shortcutLabel("Alt+Shift+K", "win"), "Alt + Shift + K");
  assert.equal(shortcutLabel("Command+Shift+K", "mac"), "⌘ ⇧ K");
  assert.equal(shortcutLabel("", "win"), "Not set");
});

test("frontMatter quotes every kind of line break so a page title can't add properties", () => {
  for (const br of ["\n", "\r", "\u2028", "\u0085"]) {
    const fm = frontMatter({ title: `Hi${br}injected` });
    assert.equal(fm.split(/\r\n|[\n\r\u2028\u2029\u0085]/).length, 4, JSON.stringify(br)); // ---, title, ---, ""
  }
});
