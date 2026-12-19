import { test } from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { buildEpub } from "../src/lib/epub.js";

test("buildEpub writes a valid EPUB layout", async () => {
  const bytes = await buildEpub({
    JSZip,
    id: "urn:uuid:1234",
    title: "Tom & Jerry <3",
    author: "Ann",
    bodyXhtml: '<p>Hello</p><img src="images/img-001.png" alt=""/>',
    images: [{ path: "images/img-001.png", mediaType: "image/png", data: new Uint8Array([137, 80, 78, 71]) }],
    modified: new Date("2026-12-19T10:00:00Z"),
  });
  // "mimetype" must be the first entry, stored uncompressed: bytes 30.. hold the name, then the content.
  const head = Buffer.from(bytes.slice(0, 80)).toString("latin1");
  assert.ok(head.startsWith("PK"));
  assert.ok(head.includes("mimetypeapplication/epub+zip"));

  const zip = await JSZip.loadAsync(bytes);
  assert.deepEqual(Object.keys(zip.files).filter((n) => !n.endsWith("/")).sort(), [
    "META-INF/container.xml",
    "OEBPS/chapter.xhtml",
    "OEBPS/content.opf",
    "OEBPS/images/img-001.png",
    "OEBPS/nav.xhtml",
    "OEBPS/style.css",
    "OEBPS/toc.ncx",
    "mimetype",
  ]);
  const opf = await zip.file("OEBPS/content.opf").async("string");
  assert.match(opf, /<dc:title>Tom &amp; Jerry &lt;3<\/dc:title>/);
  assert.match(opf, /href="images\/img-001.png" media-type="image\/png"/);
  assert.match(opf, /<meta property="dcterms:modified">2026-12-19T10:00:00Z<\/meta>/);
  const chapter = await zip.file("OEBPS/chapter.xhtml").async("string");
  assert.match(chapter, /<p>Hello<\/p>/);
});
