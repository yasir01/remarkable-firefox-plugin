// Background (event page): runs clips from the popup, the right-click menu and the keyboard shortcut.
import { loadSettings, saveSettings, publicSettings, DEFAULTS } from "./lib/settings.js";
import { RemarkableClient, RemarkableError } from "./lib/remarkable.js";
import { prepareContent, makeEpub, makeTextPdf, makeMarkdown } from "./lib/article.js";
import { captureVisible, captureFullPage } from "./lib/capture.js";
import { saveFiles } from "./lib/localsave.js";
import { ObsidianClient } from "./lib/obsidian.js";
import { helperStatus, helperWriteClip } from "./lib/helper.js";
import { enqueue, flushQueue, queueCount } from "./lib/queue.js";
import { clipFolderName, isOwnExtensionPage, parseTags, resolveFormat, sanitizeFileName, sanitizeRelativeFolder } from "./lib/util.js";

const cloud = new RemarkableClient({
  load: () => browser.storage.local.get(["deviceToken", "userToken"]),
  save: (patch) => browser.storage.local.set(patch),
});

const MIME = { epub: "application/epub+zip", pdf: "application/pdf" };
let busy = false;

function progress(text) {
  browser.runtime.sendMessage({ type: "progress", text }).catch(() => {}); // popup may be closed
}

function notify(title, message) {
  browser.notifications.create({ type: "basic", iconUrl: "icons/icon-96.png", title, message }).catch(() => {});
}

async function badge(text, color) {
  await browser.action.setBadgeBackgroundColor({ color });
  await browser.action.setBadgeText({ text });
  if (text) setTimeout(() => browser.action.setBadgeText({ text: "" }), 6000);
}

async function extract(tabId, mode) {
  try {
    await browser.scripting.executeScript({ target: { tabId }, files: ["vendor/Readability.js", "content/extract.js"] });
    const [res] = await browser.scripting.executeScript({ target: { tabId }, func: (m) => __rmExtract(m), args: [mode] }); // eslint-disable-line no-undef
    if (!res?.result) throw new Error("no result");
    return res.result;
  } catch (e) {
    throw new Error(`This page can't be clipped (Firefox blocks extensions on built-in pages and some sites). ${e.message || ""}`.trim());
  }
}

/**
 * @param {browser.tabs.Tab} tab
 * @param {object} req
 * @param {"article"|"selection"|"visible"|"fullpage"} req.clipType
 * @param {"auto"|"epub"|"pdf"} [req.format]
 * @param {boolean} [req.toRemarkable]
 * @param {boolean} [req.toLocal]
 * @param {string} [req.tags]
 * @param {string} [req.note]
 */
async function runClip(tab, req) {
  if (busy) throw new Error("A clip is already being sent. Please wait for it to finish.");
  busy = true;
  await badge("…", "#666");
  try {
    const s = await loadSettings();
    const toRemarkable = req.toRemarkable ?? s.sendToRemarkable;
    const toLocal = req.toLocal ?? s.saveLocal;
    if (!toRemarkable && !toLocal) throw new Error("No destination is selected. Pick reMarkable, Obsidian, or both.");
    if (toRemarkable && !s.deviceToken) throw new RemarkableError("not-paired", "Not paired with reMarkable yet. Open the extension options to pair.");

    const clipType = req.clipType || "article";
    const isShot = clipType === "visible" || clipType === "fullpage";
    const format = resolveFormat(clipType, req.format ?? s.format);

    progress("Reading the page…");
    // Screenshots still read the article when saving locally, so the note has text and metadata.
    const needText = !isShot || toLocal;
    const extracted = needText ? await extract(tab.id, clipType === "selection" ? "selection" : "article") : null;
    if (clipType === "selection" && !extracted.textLength && !/<img/i.test(extracted.contentHtml)) {
      throw new Error("Nothing is selected on the page.");
    }
    const meta = {
      title: extracted?.title || tab.title || "Untitled",
      author: extracted?.author || "",
      siteName: extracted?.siteName || "",
      url: extracted?.url || tab.url,
      lang: extracted?.lang || "en",
      published: extracted?.published || "",
      description: extracted?.description || "",
      sourceFooter: s.sourceFooter,
    };
    if (clipType === "selection") meta.title = `${meta.title} (selection)`;

    const wantImagesLocally = toLocal && s.saveImages && s.saveMarkdown;
    const content = extracted && !isShot ? await prepareContent(extracted, { includeImages: s.includeImages || wantImagesLocally, onProgress: progress })
      : extracted ? await prepareContent(extracted, { includeImages: wantImagesLocally, onProgress: progress })
      : null;

    // The document for the tablet (and the optional local copy).
    let docBytes = null;
    if (toRemarkable || (toLocal && (s.saveDocumentCopy || isShot))) {
      if (clipType === "fullpage") {
        docBytes = await captureFullPage(tab.id, { pageSize: s.pageSize, title: meta.title, onProgress: progress });
      } else if (clipType === "visible") {
        progress("Capturing the visible area…");
        docBytes = await captureVisible(tab.id, { pageSize: s.pageSize, title: meta.title });
      } else {
        progress(`Building the ${format.toUpperCase()}…`);
        // Images left out of the tablet copy when "include images" is off, even if they are saved locally.
        const forDoc = s.includeImages ? content : { ...content, body: stripImages(content.body), images: [] };
        docBytes = format === "pdf" ? await makeTextPdf(forDoc, meta, s.pageSize) : await makeEpub(forDoc, meta);
      }
    }

    const visibleName = sanitizeFileName(`${s.titlePrefix || ""}${meta.title}`, 120);
    const results = [];

    if (toRemarkable) {
      progress("Uploading to reMarkable…");
      await cloud.upload(visibleName, docBytes, MIME[format]);
      results.push("sent to reMarkable");
    }

    if (toLocal) {
      progress("Saving to your raw folder…");
      const files = [];
      if (s.saveMarkdown && content) {
        const md = makeMarkdown(content, meta, {
          tags: parseTags(req.tags),
          note: (req.note || "").trim(),
          clipType,
          localImages: wantImagesLocally,
        });
        files.push({ name: "clip.md", data: md, mime: "text/markdown" });
        if (wantImagesLocally) for (const img of content.images) files.push({ name: img.path, data: img.data, mime: img.mediaType });
      }
      if (s.saveSourceHtml && extracted?.sourceHtml) files.push({ name: "source.html", data: extracted.sourceHtml, mime: "text/html" });
      if (docBytes && (s.saveDocumentCopy || isShot)) files.push({ name: `${sanitizeFileName(meta.title, 60)}.${format}`, data: docBytes, mime: MIME[format] });
      if (!files.length) throw new Error("Nothing to save locally: every file type is switched off in the options.");
      results.push(await saveLocal(s, meta.title, clipFolderName(meta.title), files));
    }

    await badge("✓", "#2a7a2a");
    const summary = `${meta.title}: ${results.join(", ")}.`;
    return { ok: true, summary };
  } catch (e) {
    await badge("!", "#b00020");
    throw e;
  } finally {
    busy = false;
  }
}

// ---- Local saving: Obsidian plugin, helper program or Downloads ----

const obsidianFor = (s) => new ObsidianClient({ baseUrl: s.obsidianUrl, apiKey: s.obsidianApiKey });

async function saveToDownloads(s, clipName, files) {
  const folder = `${sanitizeRelativeFolder(s.localFolder)}/${clipName}`;
  await saveFiles(folder, files);
  return `Downloads/${folder}`;
}

/** Saves the clip's files with the chosen method; returns a short description for the user. */
async function saveLocal(s, title, clipName, files) {
  const fallback = async (why) => {
    if (!s.localFallback) throw why;
    const where = await saveToDownloads(s, clipName, files);
    return `saved to ${where} instead (${why.message})`;
  };

  if (s.localMethod === "obsidian") {
    const folder = sanitizeRelativeFolder(s.obsidianFolder);
    const ob = obsidianFor(s);
    // Older queued clips go first, so the vault keeps clip order.
    if ((await queueCount()) > 0) await flushObsidianQueue(s).catch(() => {});
    try {
      const dir = await ob.writeClip(folder, clipName, files);
      return `saved to Obsidian: ${dir}`;
    } catch (e) {
      if (e.kind === "offline" && s.obsidianWhenClosed === "queue") {
        await enqueue({ title, folder, clipName, files });
        await scheduleQueue();
        return `queued for Obsidian (${await queueCount()} waiting); it saves when Obsidian is open`;
      }
      return fallback(e);
    }
  }

  if (s.localMethod === "helper") {
    if (!s.helperFolder) return fallback(new Error("no helper folder is set in the options"));
    try {
      const dir = await helperWriteClip(s.helperFolder, clipName, files);
      return `saved to ${dir}`;
    } catch (e) {
      return fallback(e);
    }
  }

  return `saved to ${await saveToDownloads(s, clipName, files)}`;
}

async function flushObsidianQueue(s = null) {
  const settings = s || (await loadSettings());
  const ob = obsidianFor(settings);
  const r = await flushQueue((item) => ob.writeClip(item.folder, item.clipName, item.files));
  await scheduleQueue();
  if (r.saved) notify("Saved to Obsidian", `${r.saved} queued clip(s) saved.${r.left ? ` ${r.left} still waiting.` : ""}`);
  return r;
}

/** Keeps a 5-minute timer running while clips are waiting, and shows the count on the toolbar icon. */
async function scheduleQueue() {
  const n = await queueCount();
  if (n > 0) {
    browser.alarms.create("flush-queue", { periodInMinutes: 5 });
    await browser.action.setTitle({ title: `Clip to reMarkable (${n} clip${n === 1 ? "" : "s"} waiting for Obsidian)` });
  } else {
    await browser.alarms.clear("flush-queue");
    await browser.action.setTitle({ title: "Clip to reMarkable" });
  }
  return n;
}

browser.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "flush-queue" && !busy) flushObsidianQueue().catch(() => {});
});
browser.runtime.onStartup.addListener(() => {
  scheduleQueue().catch(() => {});
});

function stripImages(body) {
  const copy = body.cloneNode(true);
  copy.querySelectorAll("img").forEach((i) => i.remove());
  return copy;
}

async function clipFromShortcutOrMenu(tab, clipType) {
  try {
    const r = await runClip(tab, { clipType });
    notify("Clip sent", r.summary);
  } catch (e) {
    notify("Clip failed", e.message);
  }
}

// ---- Right-click menu ----
function createMenus() {
  browser.menus.removeAll().then(() => {
    browser.menus.create({ id: "clip-article", title: "Send article to reMarkable", contexts: ["page", "link", "image"] });
    browser.menus.create({ id: "clip-fullpage", title: "Send full page to reMarkable", contexts: ["page", "link", "image"] });
    browser.menus.create({ id: "clip-selection", title: "Send selection to reMarkable", contexts: ["selection"] });
  });
}
browser.runtime.onInstalled.addListener(createMenus);
browser.runtime.onStartup.addListener(createMenus);
browser.menus.onClicked.addListener((info, tab) => {
  const type = { "clip-article": "article", "clip-fullpage": "fullpage", "clip-selection": "selection" }[info.menuItemId];
  if (type) clipFromShortcutOrMenu(tab, type);
});

// ---- Keyboard shortcut: quick article clip with the default settings ----
browser.commands.onCommand.addListener(async (command) => {
  if (command !== "quick-clip") return;
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (tab) clipFromShortcutOrMenu(tab, "article");
});

// ---- Messages from the popup and options page ----
browser.runtime.onMessage.addListener((msg, sender) => {
  // Only our own pages may talk to the background.
  if (!isOwnExtensionPage(sender, browser.runtime.id, browser.runtime.getURL(""))) return undefined;
  const handlers = {
    async getSettings() {
      return publicSettings(await loadSettings());
    },
    async saveSettings() {
      const patch = { ...msg.patch };
      for (const k of ["deviceToken", "userToken", "deviceID", "pairedAt"]) delete patch[k];
      if ("obsidianApiKey" in patch) patch.obsidianApiKey = String(patch.obsidianApiKey || "").trim();
      await saveSettings(patch);
      return publicSettings(await loadSettings());
    },
    async resetSettings() {
      const keep = await browser.storage.local.get(["deviceToken", "userToken", "deviceID", "pairedAt", "obsidianApiKey"]);
      await browser.storage.local.clear();
      await browser.storage.local.set({ ...keep });
      return publicSettings({ ...DEFAULTS, ...keep });
    },
    async pair() {
      await cloud.pair(msg.code);
      await cloud.test();
      return publicSettings(await loadSettings());
    },
    async unpair() {
      await cloud.unpair();
      return publicSettings(await loadSettings());
    },
    async testConnection() {
      await cloud.test();
      return true;
    },
    async testObsidian() {
      return obsidianFor(await loadSettings()).test();
    },
    async testHelper() {
      const s = await loadSettings();
      const st = await helperStatus();
      const folder = s.helperFolder;
      const inside = folder && st.allowed?.some((a) => folderInside(folder, a));
      return { version: st.version, allowed: st.allowed || [], folderAllowed: Boolean(inside) };
    },
    async queueStatus() {
      return { count: await queueCount() };
    },
    async flushQueue() {
      return flushObsidianQueue();
    },
    async pageInfo() {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      try {
        return await extract(tab.id, "info");
      } catch {
        return { title: tab?.title || "", url: tab?.url || "", hasSelection: false, restricted: true };
      }
    },
    async clip() {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      return runClip(tab, msg.request);
    },
  };
  const handler = handlers[msg?.type];
  if (!handler) return undefined;
  // Errors cross the message boundary as plain objects so the UI can show the text.
  return handler().then(
    (result) => ({ ok: true, result }),
    (e) => ({ ok: false, error: e.message || String(e), kind: e.kind }),
  );
});

/** Rough check for the options page; the helper itself does the real check. */
function folderInside(folder, root) {
  const norm = (p) => p.replace(/[\\/]+/g, "/").replace(/\/$/, "").toLowerCase();
  const f = norm(folder);
  const r = norm(root);
  return f === r || f.startsWith(`${r}/`);
}
