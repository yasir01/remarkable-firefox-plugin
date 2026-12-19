// Content script: reads the page. Injected after vendor/Readability.js; the background then calls
// __rmExtract(mode) through scripting.executeScript. Nothing here changes the page.

/* global Readability */

// eslint-disable-next-line no-unused-vars
function __rmExtract(mode) {
  const meta = (sel) => document.querySelector(sel)?.getAttribute("content")?.trim() || "";
  const abs = (u) => {
    try {
      return new URL(u, document.baseURI).href;
    } catch {
      return "";
    }
  };

  /** Lazy-loading sites keep the real image in data-* attributes or a srcset; make src point at the best one. */
  function fixImages(root) {
    for (const img of root.querySelectorAll("img")) {
      const lazy =
        img.getAttribute("data-src") || img.getAttribute("data-original") || img.getAttribute("data-lazy-src") || img.getAttribute("data-url");
      const srcset = img.getAttribute("srcset") || img.getAttribute("data-srcset");
      let best = "";
      if (srcset) {
        let bestW = 0;
        for (const part of srcset.split(",")) {
          const [url, size] = part.trim().split(/\s+/);
          const w = parseFloat(size) || 1;
          if (url && w >= bestW) {
            bestW = w;
            best = url;
          }
        }
      }
      const src = best || lazy || img.getAttribute("src") || "";
      if (src && !src.startsWith("data:")) img.setAttribute("src", abs(src));
      img.removeAttribute("srcset");
      img.removeAttribute("loading");
    }
    // <picture><source> would win over <img src> in some readers; drop them.
    for (const s of root.querySelectorAll("picture source")) s.remove();
    for (const a of root.querySelectorAll("a[href]")) a.setAttribute("href", abs(a.getAttribute("href")));
  }

  const info = {
    url: location.href,
    title: document.title || meta('meta[property="og:title"]') || location.hostname,
    author: meta('meta[name="author"]') || meta('meta[property="article:author"]'),
    siteName: meta('meta[property="og:site_name"]') || location.hostname.replace(/^www\./, ""),
    description: meta('meta[name="description"]') || meta('meta[property="og:description"]'),
    published: meta('meta[property="article:published_time"]'),
    lang: document.documentElement.lang || "en",
    sourceHtml: (document.doctype ? "<!DOCTYPE html>\n" : "") + document.documentElement.outerHTML,
    hasSelection: !window.getSelection().isCollapsed,
  };

  if (mode === "info") {
    delete info.sourceHtml;
    return info;
  }

  if (mode === "selection") {
    const sel = window.getSelection();
    const div = document.createElement("div");
    for (let i = 0; i < sel.rangeCount; i++) div.appendChild(sel.getRangeAt(i).cloneContents());
    fixImages(div);
    return { ...info, contentHtml: div.innerHTML, textLength: div.textContent.trim().length };
  }

  // Article: fix images on a clone first so Readability keeps the real URLs.
  const clone = document.cloneNode(true);
  fixImages(clone);
  let article = null;
  try {
    article = new Readability(clone, { keepClasses: false }).parse();
  } catch {
    article = null;
  }
  if (article && article.content) {
    return {
      ...info,
      title: article.title || info.title,
      author: article.byline || info.author,
      siteName: article.siteName || info.siteName,
      lang: article.lang || info.lang,
      published: article.publishedTime || info.published,
      contentHtml: article.content,
      textLength: article.length || 0,
      readable: true,
    };
  }

  // Readability found no article: fall back to the whole body without scripts and styles.
  const body = document.body.cloneNode(true);
  for (const el of body.querySelectorAll("script, style, noscript, iframe, form, nav, footer, header, svg")) el.remove();
  fixImages(body);
  return { ...info, contentHtml: body.innerHTML, textLength: body.textContent.trim().length, readable: false };
}
