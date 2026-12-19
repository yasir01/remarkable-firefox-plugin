// Screenshot clips (visible area and full page) turned into a multi-page PDF. Runs in the background page.
/* global jspdf */
import { planPages, PAGE_SIZES } from "./slicer.js";

const MAX_OUTPUT_WIDTH = 1600; // device px; enough for the tablet, keeps PDFs small
const CHUNK_CSS_HEIGHT = 4000; // stays well below canvas size limits
const MAX_PAGE_CSS_HEIGHT = 60000; // an endless page (infinite scroll, or one built to stall us) is cut here

async function dataUrlToBitmap(dataUrl) {
  const blob = await (await fetch(dataUrl)).blob();
  return createImageBitmap(blob);
}

/** A tall image held as stacked bitmaps, so very long pages never need one giant canvas. */
class TallImage {
  constructor() {
    this.chunks = []; // {bitmap, y, height}
    this.width = 0;
    this.height = 0;
  }
  add(bitmap) {
    this.chunks.push({ bitmap, y: this.height, height: bitmap.height });
    this.width = Math.max(this.width, bitmap.width);
    this.height += bitmap.height;
  }
  /** Draws rows [top, top+height) of the tall image at (0, 0) of ctx, scaled by `scale`. */
  draw(ctx, top, height, scale = 1) {
    for (const c of this.chunks) {
      const from = Math.max(top, c.y);
      const to = Math.min(top + height, c.y + c.height);
      if (to <= from) continue;
      ctx.drawImage(c.bitmap, 0, from - c.y, c.bitmap.width, to - from, 0, (from - top) * scale, c.bitmap.width * scale, (to - from) * scale);
    }
  }
  close() {
    for (const c of this.chunks) c.bitmap.close();
  }
}

/** Row "busyness" for a band: mean absolute deviation of each row's luminance. Low = empty gap. */
function makeScorer(img) {
  return async (top, height) => {
    const scale = Math.min(1, 400 / img.width);
    const w = Math.max(1, Math.round(img.width * scale));
    const canvas = new OffscreenCanvas(w, height);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    // Keep vertical resolution 1:1 so the row index maps straight back to the image.
    for (const c of img.chunks) {
      const from = Math.max(top, c.y);
      const to = Math.min(top + height, c.y + c.height);
      if (to <= from) continue;
      ctx.drawImage(c.bitmap, 0, from - c.y, c.bitmap.width, to - from, 0, from - top, w, to - from);
    }
    const data = ctx.getImageData(0, 0, w, height).data;
    const scores = new Array(height);
    for (let y = 0; y < height; y++) {
      let sum = 0;
      const lum = new Float32Array(w);
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        lum[x] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        sum += lum[x];
      }
      const mean = sum / w;
      let dev = 0;
      for (let x = 0; x < w; x++) dev += Math.abs(lum[x] - mean);
      scores[y] = dev / w;
    }
    return scores;
  };
}

/** Lays the tall image out on PDF pages, cutting at gaps between lines where possible. */
async function tallImageToPdf(img, { pageSize, title }) {
  const page = PAGE_SIZES[pageSize] ?? PAGE_SIZES.remarkable;
  const margin = 12; // pt
  const contentW = page.width - margin * 2;
  const contentH = page.height - margin * 2;
  const ptPerPx = contentW / img.width;
  const pagePx = Math.floor(contentH / ptPerPx);

  const starts = await planPages(img.height, pagePx, makeScorer(img));
  const doc = new jspdf.jsPDF({ unit: "pt", format: [page.width, page.height], orientation: "portrait", compress: true });
  doc.setProperties({ title, creator: "reMarkable Web Clipper" });

  for (let i = 0; i < starts.length - 1; i++) {
    const top = starts[i];
    const h = starts[i + 1] - top;
    const canvas = new OffscreenCanvas(img.width, h);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, img.width, h);
    img.draw(ctx, top, h);
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.85 });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (i > 0) doc.addPage([page.width, page.height], "portrait");
    doc.addImage(bytes, "JPEG", margin, margin, contentW, h * ptPerPx, undefined, "FAST");
  }
  return new Uint8Array(doc.output("arraybuffer"));
}

/** Visible area of the tab → PDF. */
export async function captureVisible(tabId, { pageSize, title }) {
  const tab = await browser.tabs.get(tabId);
  const dataUrl = await browser.tabs.captureVisibleTab(tab.windowId, { format: "png" });
  const img = new TallImage();
  img.add(await dataUrlToBitmap(dataUrl));
  try {
    return await tallImageToPdf(img, { pageSize, title });
  } finally {
    img.close();
  }
}

/** Whole scrolling page → PDF. */
export async function captureFullPage(tabId, { pageSize, title, onProgress = () => {} }) {
  const run = async (func) => (await browser.scripting.executeScript({ target: { tabId }, func }))[0]?.result;

  await browser.scripting.executeScript({ target: { tabId }, files: ["content/fullpage.js"] });
  onProgress("Loading the whole page…");
  const m = await run(() => __rmFullPage.prepare()); // eslint-disable-line no-undef
  const img = new TallImage();
  try {
    const scale = Math.min(m.dpr, MAX_OUTPUT_WIDTH / m.width);
    if (m.height > MAX_PAGE_CSS_HEIGHT) {
      onProgress("The page is very long; capturing the first part only…");
      m.height = MAX_PAGE_CSS_HEIGHT;
    }
    const count = Math.ceil(m.height / CHUNK_CSS_HEIGHT);
    for (let i = 0; i < count; i++) {
      onProgress(`Capturing part ${i + 1} of ${count}…`);
      const y = i * CHUNK_CSS_HEIGHT;
      const height = Math.min(CHUNK_CSS_HEIGHT, m.height - y);
      const dataUrl = await browser.tabs.captureTab(tabId, {
        rect: { x: 0, y, width: m.width, height },
        scale,
        format: "png",
      });
      img.add(await dataUrlToBitmap(dataUrl));
    }
  } finally {
    await run(() => __rmFullPage.restore()).catch(() => {}); // eslint-disable-line no-undef
  }
  try {
    onProgress("Building the PDF…");
    return await tallImageToPdf(img, { pageSize, title });
  } finally {
    img.close();
  }
}
