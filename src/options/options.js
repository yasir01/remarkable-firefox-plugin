import { shortcutFromKey, shortcutLabel } from "../lib/util.js";
const $ = (id) => document.getElementById(id);
const ALL_SITES = { origins: ["<all_urls>"] };

async function call(type, extra = {}) {
  const res = await browser.runtime.sendMessage({ type, ...extra });
  if (!res) throw new Error("The extension did not respond. Reload it in about:debugging and try again.");
  if (!res.ok) throw new Error(res.error || "Unknown error");
  return res.result;
}

function cloudStatus(text, cls = "") {
  $("cloudStatus").textContent = text;
  $("cloudStatus").className = cls;
}

function showMethod(method) {
  for (const el of document.querySelectorAll(".method")) el.hidden = el.dataset.method !== method;
  document.querySelector(".fallback").hidden = method === "downloads";
}

function render(s) {
  $("pairState").textContent = s.paired ? `Paired${s.pairedAt ? ` since ${new Date(s.pairedAt).toLocaleDateString()}` : ""}.` : "Not paired.";
  $("pairForm").hidden = s.paired;
  $("pairedActions").hidden = !s.paired;
  for (const el of document.querySelectorAll("[data-key]")) {
    const v = s[el.dataset.key];
    if (el.type === "checkbox") el.checked = Boolean(v);
    else if (el.type === "radio") el.checked = el.value === v;
    else el.value = v ?? "";
  }
  showMethod(s.localMethod);
  $("obsidianKey").value = "";
  $("obsidianKey").placeholder = s.obsidianKeySet ? "Saved (hidden). Paste a new key to replace it." : "Paste the API key";
  $("obsidianOpen").href = s.obsidianUrl || "https://127.0.0.1:27124";
  $("fallbackPreview").textContent = `Downloads/${s.localFolder || "raw"}`;
  $("helperFolder").placeholder = navigator.platform.startsWith("Mac") ? "/Users/you/Obsidian/Vault/raw" : "D:\\Obsidian\\Vault\\raw";
  $("folderPreview").textContent = `Downloads/${s.localFolder || "raw"}/<date> <time> <title>/`;
}

let savedTimer;
async function saveField(el) {
  if (el.type === "radio" && !el.checked) return;
  const value = el.type === "checkbox" ? el.checked : el.value.trim();
  const s = await call("saveSettings", { patch: { [el.dataset.key]: value } });
  render(s);
  $("saved").textContent = "Saved.";
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => ($("saved").textContent = ""), 1500);
}

for (const el of document.querySelectorAll("[data-key]")) {
  el.addEventListener("change", () => saveField(el).catch((e) => alert(e.message)));
}

$("pair").addEventListener("click", async () => {
  $("pair").disabled = true;
  cloudStatus("Pairing…");
  try {
    render(await call("pair", { code: $("code").value }));
    $("code").value = "";
    cloudStatus("Paired. Clips will now sync to your tablet.", "ok");
  } catch (e) {
    cloudStatus(e.message, "err");
  } finally {
    $("pair").disabled = false;
  }
});

$("test").addEventListener("click", async () => {
  cloudStatus("Testing…");
  try {
    await call("testConnection");
    cloudStatus("Connection works.", "ok");
  } catch (e) {
    cloudStatus(e.message, "err");
  }
});

$("unpair").addEventListener("click", async () => {
  if (!confirm("Unpair from reMarkable? You'll need a new one-time code to pair again.")) return;
  render(await call("unpair"));
  cloudStatus("Unpaired. You can also remove this browser at my.remarkable.com.");
});

$("reset").addEventListener("click", async () => {
  if (!confirm("Reset all options to their defaults? Your reMarkable pairing is kept.")) return;
  render(await call("resetSettings"));
});

async function checkPermission() {
  $("permWarn").hidden = await browser.permissions.contains(ALL_SITES);
}
$("grant").addEventListener("click", async () => {
  await browser.permissions.request(ALL_SITES);
  checkPermission();
});

checkPermission();
call("getSettings").then(render, (e) => cloudStatus(e.message, "err"));

// ---- Keyboard shortcuts: record a key combination and save it with commands.update ----
const OS = browser.runtime.getPlatformInfo().then((p) => p.os);

function shortcutStatus(text, cls = "") {
  $("shortcutStatus").textContent = text;
  $("shortcutStatus").className = `small ${cls}`;
}

async function showShortcuts() {
  const os = await OS;
  const cmds = await browser.commands.getAll();
  for (const row of document.querySelectorAll(".shortcut")) {
    const cmd = cmds.find((c) => c.name === row.dataset.command);
    const input = row.querySelector(".keys");
    input.dataset.shortcut = cmd?.shortcut || "";
    input.value = shortcutLabel(cmd?.shortcut, os);
  }
}

async function setShortcut(name, shortcut) {
  const cmds = await browser.commands.getAll();
  const clash = shortcut && cmds.find((c) => c.name !== name && c.shortcut === shortcut);
  if (clash) throw new Error("The other shortcut already uses those keys.");
  await browser.commands.update({ name, shortcut });
}

for (const row of document.querySelectorAll(".shortcut")) {
  const name = row.dataset.command;
  const input = row.querySelector(".keys");
  const stop = () => { input.classList.remove("recording"); showShortcuts(); };
  input.addEventListener("focus", () => {
    input.classList.add("recording");
    input.value = "Press keys…";
    shortcutStatus("");
  });
  input.addEventListener("blur", stop);
  input.addEventListener("keydown", async (e) => {
    if (e.key === "Tab") return;
    e.preventDefault();
    if (e.key === "Escape") { input.blur(); return; }
    const r = shortcutFromKey(e, await OS);
    if (r.pending) return;
    if (r.error) { shortcutStatus(r.error, "err"); return; }
    try {
      await setShortcut(name, r.shortcut);
      shortcutStatus(/^(Ctrl|Command)\+[A-Z0-9]$/.test(r.shortcut)
        ? "Saved. Firefox already uses most Ctrl/⌘ + letter keys, so this one may not work. Adding Shift is safer."
        : "Shortcut saved.", "ok");
      input.blur();
    } catch (err) {
      shortcutStatus(err.message || "Firefox didn't accept that shortcut. Try another.", "err");
    }
  });
  row.querySelector(".default").addEventListener("click", async () => {
    await browser.commands.reset(name);
    await showShortcuts();
    shortcutStatus("Shortcut set back to the default.", "ok");
  });
  row.querySelector(".clear").addEventListener("click", async () => {
    await browser.commands.update({ name, shortcut: "" });
    await showShortcuts();
    shortcutStatus("Shortcut removed.", "ok");
  });
}
showShortcuts();

// ---- Obsidian plugin ----
function statusLine(id, text, cls = "") {
  $(id).textContent = text;
  $(id).className = `small ${cls}`;
}

$("obsidianKey").addEventListener("change", async () => {
  const key = $("obsidianKey").value.trim();
  if (!key) return;
  render(await call("saveSettings", { patch: { obsidianApiKey: key } }));
  statusLine("obsidianStatus", "API key saved.", "ok");
});

$("testObsidian").addEventListener("click", async () => {
  statusLine("obsidianStatus", "Testing…");
  try {
    const r = await call("testObsidian");
    statusLine("obsidianStatus", `Connected to Obsidian (Local REST API ${r.pluginVersion || "?"}).`, "ok");
  } catch (e) {
    statusLine("obsidianStatus", e.message, "err");
  }
});

async function refreshQueue() {
  const { count } = await call("queueStatus");
  $("queueInfo").textContent = count ? `${count} clip${count === 1 ? "" : "s"} waiting for Obsidian.` : "";
  $("flushQueue").hidden = !count;
}
$("flushQueue").addEventListener("click", async () => {
  statusLine("obsidianStatus", "Saving waiting clips…");
  try {
    const r = await call("flushQueue");
    statusLine("obsidianStatus", r.left ? `Saved ${r.saved}; ${r.left} still waiting. ${r.errors.join(" ")}` : `Saved ${r.saved}.`, r.left ? "err" : "ok");
  } catch (e) {
    statusLine("obsidianStatus", e.message, "err");
  }
  refreshQueue();
});
refreshQueue().catch(() => {});

// ---- Helper ----
$("testHelper").addEventListener("click", async () => {
  statusLine("helperStatus", "Testing…");
  try {
    const r = await call("testHelper");
    const allowed = r.allowed.length ? r.allowed.join(", ") : "none";
    if (!$("helperFolder").value.trim()) statusLine("helperStatus", `Helper ${r.version} works. Allowed folders: ${allowed}. Now enter the folder to save clips to.`, "ok");
    else if (r.folderAllowed) statusLine("helperStatus", `Helper ${r.version} works and may save to this folder.`, "ok");
    else statusLine("helperStatus", `Helper ${r.version} works, but this folder isn't inside an allowed folder (${allowed}). Run install again with --allow for it.`, "err");
  } catch (e) {
    statusLine("helperStatus", e.message, "err");
  }
});
