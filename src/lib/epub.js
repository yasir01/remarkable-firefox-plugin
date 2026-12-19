// Builds a small EPUB 3 (with an EPUB 2 toc.ncx for older readers) from one XHTML chapter.
// Pure: JSZip is passed in, so the tests can run it in Node.
import { escapeXml } from "./util.js";

const CSS = `body { font-family: serif; line-height: 1.45; margin: 0 4%; }
h1 { font-size: 1.6em; line-height: 1.2; margin: 0.6em 0 0.3em; }
.byline { font-style: italic; margin: 0 0 1.2em; }
img { max-width: 100%; height: auto; }
figure { margin: 1em 0; }
figcaption { font-size: 0.85em; font-style: italic; }
pre, code { font-family: monospace; font-size: 0.85em; white-space: pre-wrap; }
blockquote { margin: 1em 1.5em; font-style: italic; }
table { border-collapse: collapse; } td, th { border: 1px solid #888; padding: 0.2em 0.4em; }
.source { margin-top: 2em; font-size: 0.8em; border-top: 1px solid #888; padding-top: 0.5em; word-break: break-all; }`;

/**
 * @param {object} p
 * @param {any} p.JSZip
 * @param {string} p.id          unique id (urn:uuid:...)
 * @param {string} p.title
 * @param {string} [p.author]
 * @param {string} [p.lang]
 * @param {string} p.bodyXhtml   well-formed XHTML for the inside of <body>
 * @param {{path: string, mediaType: string, data: Uint8Array|ArrayBuffer|Blob}[]} [p.images]  path is relative to OEBPS/, e.g. "images/img-001.jpg"
 * @param {Date} [p.modified]
 * @returns {Promise<Uint8Array>}
 */
export async function buildEpub({ JSZip, id, title, author = "", lang = "en", bodyXhtml, images = [], modified = new Date() }) {
  const zip = new JSZip();
  // The mimetype entry must be first and uncompressed.
  zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
  zip.file(
    "META-INF/container.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`,
  );

  const t = escapeXml(title || "Untitled");
  const langAttr = escapeXml(lang || "en");
  const stamp = modified.toISOString().replace(/\.\d{3}Z$/, "Z");

  const imageItems = images
    .map((img, i) => `    <item id="img${i + 1}" href="${escapeXml(img.path)}" media-type="${escapeXml(img.mediaType)}"/>`)
    .join("\n");

  zip.file(
    "OEBPS/content.opf",
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="${langAttr}">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${escapeXml(id)}</dc:identifier>
    <dc:title>${t}</dc:title>
    <dc:language>${langAttr}</dc:language>
${author ? `    <dc:creator>${escapeXml(author)}</dc:creator>\n` : ""}    <meta property="dcterms:modified">${stamp}</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="css" href="style.css" media-type="text/css"/>
    <item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/>
${imageItems}
  </manifest>
  <spine toc="ncx">
    <itemref idref="chapter"/>
  </spine>
</package>`,
  );

  zip.file(
    "OEBPS/nav.xhtml",
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${langAttr}">
<head><title>${t}</title></head>
<body><nav epub:type="toc"><ol><li><a href="chapter.xhtml">${t}</a></li></ol></nav></body>
</html>`,
  );

  zip.file(
    "OEBPS/toc.ncx",
    `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="${escapeXml(id)}"/></head>
  <docTitle><text>${t}</text></docTitle>
  <navMap><navPoint id="p1" playOrder="1"><navLabel><text>${t}</text></navLabel><content src="chapter.xhtml"/></navPoint></navMap>
</ncx>`,
  );

  zip.file("OEBPS/style.css", CSS);
  zip.file(
    "OEBPS/chapter.xhtml",
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${langAttr}">
<head><title>${t}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
<body>
${bodyXhtml}
</body>
</html>`,
  );

  for (const img of images) zip.file(`OEBPS/${img.path}`, img.data);

  return zip.generateAsync({ type: "uint8array", mimeType: "application/epub+zip", compression: "DEFLATE" });
}
