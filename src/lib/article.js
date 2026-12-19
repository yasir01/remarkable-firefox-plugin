// Turns extracted page HTML into clean XHTML (for EPUB) and Markdown (for Obsidian), with local image copies.
// Runs in the background page (needs DOMParser, fetch, OffscreenCanvas; Turndown and JSZip as globals).
/* global TurndownService, JSZip */
import { buildEpub } from "./epub.js";
import { escapeXml, extensionForMime, frontMatter, isoDateTime } from "./util.js";
import { PAGE_SIZES } from "./slicer.js";

const XHTML_NS = "http://www.w3.org/1999/xhtml";

const KEEP_TAGS = new Set(
  ("a abbr b blockquote br caption cite code dd del dfn div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr i img ins kbd " +
    "li mark ol p pre q s samp section article small span strong sub sup table tbody td tfoot th thead tr u ul var time")
    .split(" "),
);
const DROP_TAGS = new Set("script style noscript iframe object embed form input button select textarea svg canvas video audio template link meta".split(" "));
const KEEP_ATTRS = new Set(["href", "src", "alt", "title", "colspan", "rowspan", "lang", "dir", "datetime"]);

const MAX_IMAGES = 60;
const MAX_IMAGE_ATTEMPTS = 120; // failed downloads count too, so a page can't stall a clip with thousands of dead images
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_CONTENT_CHARS = 5_000_000;

/** True for hosts on this computer or the local network (loopback, private, link-local, .local). */
export function isPrivateHost(hostname) {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || !h.includes(".") && !h.includes(":")) return true;
  const v4 = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  if (h.includes(":")) return h === "::1" || h === "::" || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || h.startsWith("::ffff:");
  return false;
}

/**
 * Decides whether an image may be downloaded, and whether to send cookies with it.
 * Images on this computer or the local network are only fetched when the page itself is on one
 * (an intranet page), so a public page can't make the extension poke your router or local apps.
 * Cookies are only sent to the page's own site, as a normal visit would.
 */
export function imageFetchPolicy(src, pageUrl) {
  if (/^data:image\//i.test(src)) return { allowed: true, credentials: "omit" };
  let u, page;
  try { u = new URL(src); } catch { return { allowed: false }; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { allowed: false };
  try { page = new URL(pageUrl); } catch { page = null; }
  if (isPrivateHost(u.hostname) && !(page && isPrivateHost(page.hostname))) return { allowed: false };
  return { allowed: true, credentials: page && page.origin === u.origin ? "include" : "omit" };
}

/** Removes anything an e-reader or XML parser would choke on, keeping the article structure. */
function cleanTree(root) {
  const walk = (el) => {
    for (const child of [...el.children]) {
      const tag = child.localName;
      if (DROP_TAGS.has(tag)) {
        child.remove();
        continue;
      }
      walk(child);
      if (!KEEP_TAGS.has(tag)) {
        child.replaceWith(...child.childNodes); // unwrap unknown / custom elements, keep their text
        continue;
      }
      for (const attr of [...child.attributes]) {
        if (!KEEP_ATTRS.has(attr.name)) child.removeAttribute(attr.name);
      }
      const href = child.getAttribute("href");
      if (href && !/^(https?:|mailto:|#)/i.test(href.trim())) child.removeAttribute("href"); // no javascript:, data:, file: …
    }
  };
  walk(root);
  for (const img of [...root.querySelectorAll("img")]) {
    const src = img.getAttribute("src") || "";
    if (!/^https?:|^data:image\//i.test(src)) img.remove();
  }
}

async function fetchWithTimeout(url, credentials, ms = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const resp = await fetch(url, { signal: ctrl.signal, credentials, redirect: "follow" });
    const len = Number(resp.headers.get("content-length") || 0);
    if (len > MAX_IMAGE_BYTES) throw new Error("too large");
    return { resp, blob: resp.ok ? await resp.blob() : null };
  } finally {
    clearTimeout(timer);
  }
}

/** Downloads one image; formats e-readers often can't show (webp, avif, …) are converted to JPEG. */
async function loadImage(src, pageUrl) {
  const policy = imageFetchPolicy(src, pageUrl);
  if (!policy.allowed) throw new Error("blocked");
  const { resp, blob: body } = await fetchWithTimeout(src, policy.credentials);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  if (resp.redirected && !imageFetchPolicy(resp.url, pageUrl).allowed) throw new Error("blocked");
  let blob = body;
  if (blob.size > MAX_IMAGE_BYTES) throw new Error("too large");
  let mime = (blob.type || "").split(";")[0].toLowerCase();
  if (!extensionForMime(mime) || mime === "image/svg+xml") {
    // SVG goes to JPEG too: reMarkable's EPUB renderer is unreliable with it.
    const bmp = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, bmp.width, bmp.height);
    ctx.drawImage(bmp, 0, 0);
    bmp.close();
    blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.88 });
    mime = "image/jpeg";
  }
  return { mime, data: new Uint8Array(await blob.arrayBuffer()) };
}

/**
 * @param {object} extracted   result of content/extract.js
 * @param {object} opts
 * @param {boolean} opts.includeImages
 * @param {(msg: string) => void} [opts.onProgress]
 * @returns {Promise<{doc: Document, body: HTMLElement, images: {path, mediaType, data, originalUrl}[]}>}
 */
export async function prepareContent(extracted, { includeImages, onProgress = () => {} }) {
  const html = String(extracted.contentHtml || "").slice(0, MAX_CONTENT_CHARS);
  const doc = new DOMParser().parseFromString(`<!DOCTYPE html><html><body>${html}</body></html>`, "text/html");
  const body = doc.body;
  cleanTree(body);

  const images = [];
  const imgs = [...body.querySelectorAll("img")];
  if (!includeImages) {
    imgs.forEach((img) => img.remove());
  } else {
    const bySrc = new Map();
    let n = 0;
    let attempts = 0;
    for (const img of imgs) {
      const src = img.getAttribute("src");
      if (bySrc.has(src)) {
        const known = bySrc.get(src);
        if (known) img.setAttribute("src", known);
        else img.remove();
        continue;
      }
      if (n >= MAX_IMAGES || attempts >= MAX_IMAGE_ATTEMPTS) {
        img.remove();
        continue;
      }
      onProgress(`Downloading image ${n + 1} of ${Math.min(imgs.length, MAX_IMAGES)}…`);
      attempts++;
      try {
        const { mime, data } = await loadImage(src, extracted.url);
        n++;
        const path = `images/img-${String(n).padStart(3, "0")}.${extensionForMime(mime)}`;
        images.push({ path, mediaType: mime, data, originalUrl: src });
        bySrc.set(src, path);
        img.setAttribute("src", path);
        if (!img.hasAttribute("alt")) img.setAttribute("alt", "");
      } catch {
        bySrc.set(src, null);
        img.remove(); // unreachable image: leave it out rather than show a broken link
      }
    }
  }
  return { doc, body, images };
}

/** Serializes the cleaned body as XHTML for the EPUB chapter, with a title header and optional source footer. */
function bodyToXhtml(body, { title, author, siteName, url, sourceFooter }) {
  const ser = new XMLSerializer();
  const inner = [...body.childNodes]
    .map((n) => ser.serializeToString(n))
    .join("")
    .replace(new RegExp(` xmlns="${XHTML_NS}"`, "g"), "");
  const byline = [author, siteName].filter(Boolean).join(" · ");
  return [
    `<h1>${escapeXml(title)}</h1>`,
    byline ? `<p class="byline">${escapeXml(byline)}</p>` : "",
    inner,
    sourceFooter ? `<p class="source">Source: <a href="${escapeXml(url)}">${escapeXml(url)}</a><br/>Clipped ${escapeXml(isoDateTime())}</p>` : "",
  ].join("\n");
}

export async function makeEpub(content, meta) {
  const xhtml = bodyToXhtml(content.body, meta);
  return buildEpub({
    JSZip,
    id: `urn:uuid:${crypto.randomUUID()}`,
    title: meta.title,
    author: meta.author || meta.siteName,
    lang: (meta.lang || "en").split(/[-_]/)[0],
    bodyXhtml: xhtml,
    images: content.images,
  });
}

/** Text clips as PDF: lays the cleaned article out with jsPDF's text engine (one column, simple styling). */
export async function makeTextPdf(content, meta, pageSizeName) {
  const page = PAGE_SIZES[pageSizeName] ?? PAGE_SIZES.remarkable;
  // eslint-disable-next-line no-undef
  const pdf = new jspdf.jsPDF({ unit: "pt", format: [page.width, page.height], compress: true });
  pdf.setProperties({ title: meta.title, author: meta.author || "", creator: "reMarkable Web Clipper" });
  const margin = 36;
  const width = page.width - margin * 2;
  let y = margin;

  const ensure = (h) => {
    if (y + h > page.height - margin) {
      pdf.addPage([page.width, page.height], "portrait");
      y = margin;
    }
  };
  const write = (text, { size = 11, style = "normal", gap = 6, font = "times" } = {}) => {
    const clean = text.replace(/\s+/g, " ").trim();
    if (!clean) return;
    pdf.setFont(font, style);
    pdf.setFontSize(size);
    const lineH = size * 1.35;
    for (const line of pdf.splitTextToSize(clean, width)) {
      ensure(lineH);
      pdf.text(line, margin, y + size);
      y += lineH;
    }
    y += gap;
  };
  const addImage = async (img) => {
    const entry = content.images.find((i) => i.path === img.getAttribute("src"));
    if (!entry || entry.mediaType === "image/svg+xml") return;
    const bmp = await createImageBitmap(new Blob([entry.data], { type: entry.mediaType }));
    const w = Math.min(width, bmp.width * 0.75);
    const h = (bmp.height / bmp.width) * w;
    bmp.close();
    const fit = Math.min(1, (page.height - margin * 2) / h);
    ensure(h * fit);
    const fmt = entry.mediaType === "image/png" ? "PNG" : entry.mediaType === "image/gif" ? "GIF" : "JPEG";
    pdf.addImage(entry.data, fmt, margin, y, w * fit, h * fit, undefined, "FAST");
    y += h * fit + 8;
  };

  write(meta.title, { size: 20, style: "bold", gap: 4, font: "helvetica" });
  const byline = [meta.author, meta.siteName].filter(Boolean).join(" · ");
  if (byline) write(byline, { size: 10, style: "italic", gap: 14 });

  const blockTags = /^(p|h[1-6]|li|blockquote|pre|figcaption|dt|dd|caption|tr)$/;
  const walk = async (el) => {
    for (const node of el.childNodes) {
      if (node.nodeType !== 1) continue;
      const tag = node.localName;
      if (tag === "img") {
        await addImage(node);
      } else if (blockTags.test(tag)) {
        for (const img of node.querySelectorAll("img")) await addImage(img);
        const text = node.textContent;
        if (/^h[1-6]$/.test(tag)) write(text, { size: 18 - Number(tag[1]) * 1.2, style: "bold", gap: 4, font: "helvetica" });
        else if (tag === "li") write(`• ${text}`, {});
        else if (tag === "pre") write(text, { size: 9, font: "courier" });
        else if (tag === "blockquote") write(text, { style: "italic" });
        else write(text, {});
      } else {
        await walk(node);
      }
    }
  };
  await walk(content.body);
  if (meta.sourceFooter) write(`Source: ${meta.url}`, { size: 8, gap: 0 });
  return new Uint8Array(pdf.output("arraybuffer"));
}

/**
 * Clipped text must stay text in Obsidian. Templater runs <% … %> and Dataview runs `= …` / `$= …`
 * (and ```dataviewjs blocks) when those plugins are set to; a zero-width space breaks them up,
 * even inside code, without visibly changing the note.
 */
export function neutraliseMarkdown(md) {
  return md
    .replace(/<%/g, "<\u200B%")
    .replace(/%>/g, "%\u200B>")
    .replace(/`(\$?=)/g, "`\u200B$1")
    .replace(/^(\s*(`{3,}|~{3,})\s*)(dataview|dataviewjs|tasks|templater)/gim, "$1\u200B$3");
}

/** Markdown note with Obsidian properties. Image links point at the clip's local images/ folder. */
export function makeMarkdown(content, meta, { tags, note, clipType, localImages }) {
  const td = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-", emDelimiter: "*" });
  const body = content.body.cloneNode(true);
  if (!localImages) {
    // Images not saved locally: link to the originals instead.
    for (const img of body.querySelectorAll("img")) {
      const entry = content.images.find((i) => i.path === img.getAttribute("src"));
      if (entry) img.setAttribute("src", entry.originalUrl);
    }
  }
  td.escape = ((escape) => (text) => escape(text).replace(/</g, "&lt;"))(td.escape.bind(td)); // page text can't become HTML
  const md = neutraliseMarkdown(td.turndown(body.innerHTML));
  const title = neutraliseMarkdown(td.escape(String(meta.title || "Untitled").replace(/\s+/g, " ").trim()));
  const props = frontMatter({
    title: meta.title,
    source: meta.url,
    author: meta.author ? [meta.author] : undefined,
    site: meta.siteName,
    published: meta.published,
    created: isoDateTime(),
    clip_type: clipType,
    description: meta.description,
    tags,
  });
  const noteBlock = note ? `> [!note] My note\n> ${note.replace(/\n/g, "\n> ")}\n\n` : "";
  return `${props}# ${title}\n\n${noteBlock}${md}\n`;
}
