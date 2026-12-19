// Settings live in browser.storage.local only (never storage.sync), because they include the device token.

export const DEFAULTS = Object.freeze({
  // reMarkable cloud
  deviceToken: "",
  deviceID: "",
  userToken: "",
  pairedAt: "",

  // Destinations
  sendToRemarkable: true,
  saveLocal: false,

  // Format
  format: "auto", // auto | epub | pdf
  pageSize: "remarkable", // remarkable | a4

  // Local saving: "downloads" | "obsidian" (Local REST API plugin) | "helper" (rmclip-helper program)
  localMethod: "downloads",
  localFallback: true, // if the plugin or helper fails, save to Downloads instead

  // Downloads method: folder inside Downloads
  localFolder: "raw",

  // Obsidian plugin method
  obsidianUrl: "https://127.0.0.1:27124",
  obsidianApiKey: "",
  obsidianFolder: "raw",
  obsidianWhenClosed: "queue", // queue | downloads

  // Helper method: absolute folder path (must be inside a folder the helper allows)
  helperFolder: "",

  saveMarkdown: true,
  saveImages: true,
  saveSourceHtml: false, // the raw page can contain session tokens and personal data
  saveDocumentCopy: true,

  // Clip options
  includeImages: true,
  titlePrefix: "",
  sourceFooter: true,
});

/** Keys holding secrets: never sent to the popup or shown in the options page. */
export const SECRET_KEYS = ["deviceToken", "userToken", "obsidianApiKey"];

export async function loadSettings() {
  const stored = await browser.storage.local.get(null);
  return { ...DEFAULTS, ...stored };
}

export async function saveSettings(patch) {
  const clean = {};
  for (const [k, v] of Object.entries(patch)) if (k in DEFAULTS) clean[k] = v;
  await browser.storage.local.set(clean);
}

/** Settings safe to hand to UI pages. */
export function publicSettings(s) {
  const out = { ...s, paired: Boolean(s.deviceToken), obsidianKeySet: Boolean(s.obsidianApiKey) };
  for (const k of SECRET_KEYS) delete out[k];
  return out;
}
