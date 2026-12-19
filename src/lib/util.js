// Small pure helpers shared by the background page and the tests.

/** Characters Windows (and reMarkable/Obsidian) do not accept in file names. */
const BAD_CHARS = /[<>:"/\\|?*\u0000-\u001f#^[\]]/g;
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/** Turns any page title into a safe single path segment. */
export function sanitizeFileName(name, maxLength = 80) {
  let s = String(name ?? "")
    .replace(BAD_CHARS, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "")
    .replace(/^[. ]+/g, ""); // a leading dot hides the file on macOS
  if (s.length > maxLength) s = s.slice(0, maxLength).replace(/[. ]+$/g, "").trim();
  if (!s || RESERVED.test(s)) s = s ? `_${s}` : "Untitled";
  return s;
}

/** Cleans a user-typed folder path relative to Downloads: "raw", "notes/raw". Never allows "..". */
export function sanitizeRelativeFolder(folder) {
  const parts = String(folder ?? "")
    .split(/[\\/]+/)
    .map((p) => p.trim())
    .filter((p) => p && p !== "." && p !== "..")
    .map((p) => sanitizeFileName(p));
  return parts.join("/") || "raw";
}

const pad = (n) => String(n).padStart(2, "0");

/** 2026-12-19 */
export function isoDate(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 2026-12-19T14:32:05 (local time, what Obsidian shows for a date-time property) */
export function isoDateTime(d = new Date()) {
  return `${isoDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** "2026-12-19 1432 Title" — the time keeps two clips of one page on one day apart. */
export function clipFolderName(title, d = new Date()) {
  return `${isoDate(d)} ${pad(d.getHours())}${pad(d.getMinutes())} ${sanitizeFileName(title, 70)}`;
}

/** Parses "a, b c,#d" into ["a","b","c","d"] (Obsidian tags can't contain spaces). */
export function parseTags(input) {
  return [
    ...new Set(
      String(input ?? "")
        .split(/[,\s]+/)
        .map((t) => t.replace(/^#/, "").trim())
        .filter(Boolean),
    ),
  ];
}

function yamlScalar(value) {
  const s = String(value);
  const plainSafe = /^[A-Za-z][A-Za-z0-9 ._/()+-]*$/.test(s) && !/\s$/.test(s) && !/^(true|false|null|yes|no|on|off|y|n)$/i.test(s);
  if (plainSafe) return s;
  // Quote everything else. JSON strings are YAML double-quoted scalars, but JSON leaves some
  // characters raw that YAML treats as line breaks, so escape those too.
  return JSON.stringify(s).replace(/[\u0085\u2028\u2029\u007f]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
}

/** Obsidian "properties" block. Arrays become YAML lists; empty values are left out. */
export function frontMatter(props) {
  const lines = ["---"];
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value)) {
      if (!value.length) continue;
      lines.push(`${key}:`);
      for (const v of value) lines.push(`  - ${yamlScalar(v)}`);
    } else {
      lines.push(`${key}: ${yamlScalar(value)}`);
    }
  }
  lines.push("---", "");
  return lines.join("\n");
}

export function escapeXml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Picks the output format for a clip type when the setting is "auto". */
export function resolveFormat(clipType, preference) {
  if (clipType === "fullpage" || clipType === "visible") return "pdf"; // images: layout matters
  if (preference === "epub" || preference === "pdf") return preference;
  return "epub";
}

/** Maps an image MIME type to the extension used in EPUB/Markdown output. */
export function extensionForMime(mime) {
  return { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/svg+xml": "svg" }[mime] ?? null;
}

/**
 * True when a runtime message comes from one of this extension's own pages (popup, options — even when
 * the options page is open in a tab). Content scripts carry the web page's URL, so they are refused.
 */
export function isOwnExtensionPage(sender, ownId, ownOrigin) {
  return Boolean(sender && sender.id === ownId && typeof sender.url === "string" && sender.url.startsWith(ownOrigin));
}

// Turns a keydown into a Firefox shortcut string ("Ctrl+Shift+K"), or returns { error } saying why not.
// Uses event.code (the physical key), so Option-letters on a Mac and non-English layouts still work.
const NAMED_KEYS = {
  Comma: "Comma", Period: "Period", Space: "Space", Home: "Home", End: "End", PageUp: "PageUp",
  PageDown: "PageDown", Insert: "Insert", Delete: "Delete", ArrowUp: "Up", ArrowDown: "Down",
  ArrowLeft: "Left", ArrowRight: "Right",
};
export function shortcutFromKey(e, os) {
  if (["Shift", "Control", "Alt", "Meta", "OS"].includes(e.key)) return { pending: true };
  let key = null;
  const code = e.code || "";
  if (/^Key[A-Z]$/.test(code)) key = code.slice(3);
  else if (/^Digit[0-9]$/.test(code)) key = code.slice(5);
  else if (/^F([1-9]|1[0-2])$/.test(code)) key = code;
  else if (NAMED_KEYS[code]) key = NAMED_KEYS[code];
  if (!key) return { error: "That key can't be used. Use a letter, number, F1–F12, an arrow or Home/End/Page keys." };
  const mac = os === "mac";
  const mods = [];
  if (mac) {
    if (e.metaKey) mods.push("Command");
    if (e.altKey) mods.push("Alt");
    if (e.ctrlKey) mods.push("MacCtrl");
  } else {
    if (e.ctrlKey) mods.push("Ctrl");
    if (e.altKey) mods.push("Alt");
  }
  if (mods.length === 0) {
    return { error: mac ? "Hold ⌘ Command, ⌥ Option or Control as well." : "Hold Ctrl or Alt as well." };
  }
  if (mods.length > 2) return { error: "Use at most two of Ctrl, Alt and Command." };
  if (e.shiftKey) mods.push("Shift");
  return { shortcut: [...mods, key].join("+") };
}

// Shows a Firefox shortcut string the way the keyboard labels it.
export function shortcutLabel(shortcut, os) {
  if (!shortcut) return "Not set";
  if (os !== "mac") return shortcut.replace(/\+/g, " + ");
  const names = { Command: "⌘", Alt: "⌥", MacCtrl: "⌃", Ctrl: "⌘", Shift: "⇧" };
  return shortcut.split("+").map((p) => names[p] || p).join(" ");
}
