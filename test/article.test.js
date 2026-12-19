// Runs the article pipeline (clean → images → EPUB / Markdown) against a DOM from jsdom.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import JSZip from "jszip";
import TurndownService from "turndown";

let prepareContent, makeEpub, makeMarkdown, imageFetchPolicy, neutraliseMarkdown;
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

before(async () => {
  const { window } = new JSDOM("");
  globalThis.DOMParser = window.DOMParser;
  globalThis.XMLSerializer = window.XMLSerializer;
  globalThis.TurndownService = TurndownService;
  globalThis.JSZip = JSZip;
  globalThis.fetch = async (url) => {
    if (url.includes("missing")) return new Response("", { status: 404 });
    return new Response(PNG, { headers: { "Content-Type": "image/png" } });
  };
  ({ prepareContent, makeEpub, makeMarkdown, imageFetchPolicy, neutraliseMarkdown } = await import("../src/lib/article.js"));
});

const extracted = {
  contentHtml: `
    <div class="x" onclick="evil()"><h2 id="a">Part 1</h2>
    <p style="color:red">Hello <b>world</b> &amp; <my-widget>friends</my-widget><br></p>
    <script>alert(1)</script><iframe src="https://ads"></iframe>
    <img src="https://site.test/a.png" alt="A">
    <img src="https://site.test/a.png">
    <img src="https://site.test/missing.png">
    <img src="javascript:alert(1)">
    <a href="javascript:alert(1)">bad link</a> <a href="https://ok.test/">good link</a></div>`,
};
const meta = { title: "My Title", author: "Ann", siteName: "Site", url: "https://site.test/post?a=1&b=2", lang: "en-GB", sourceFooter: true };

test("prepareContent cleans the HTML and downloads each image once", async () => {
  const c = await prepareContent(extracted, { includeImages: true });
  const html = c.body.innerHTML;
  assert.doesNotMatch(html, /script|iframe|onclick|style=|class=|my-widget|javascript:/);
  assert.match(html, /friends/);
  assert.equal(c.images.length, 1);
  assert.equal(c.images[0].path, "images/img-001.png");
  assert.equal(c.body.querySelectorAll('img[src="images/img-001.png"]').length, 2);
  assert.equal(c.body.querySelectorAll("img").length, 2); // missing + javascript: removed
});

test("prepareContent can leave images out", async () => {
  const c = await prepareContent(extracted, { includeImages: false });
  assert.equal(c.images.length, 0);
  assert.equal(c.body.querySelectorAll("img").length, 0);
});

test("makeEpub produces a chapter that parses as XML", async () => {
  const c = await prepareContent(extracted, { includeImages: true });
  const bytes = await makeEpub(c, meta);
  const zip = await JSZip.loadAsync(bytes);
  const chapter = await zip.file("OEBPS/chapter.xhtml").async("string");
  const { window } = new JSDOM("");
  const doc = new window.DOMParser().parseFromString(chapter, "application/xhtml+xml");
  assert.equal(doc.getElementsByTagName("parsererror").length, 0, chapter);
  assert.match(chapter, /<h1>My Title<\/h1>/);
  assert.match(chapter, /<br\/>/);
  assert.match(chapter, /Source: <a href="https:\/\/site.test\/post\?a=1&amp;b=2">/);
  assert.ok(zip.file("OEBPS/images/img-001.png"));
  const opf = await zip.file("OEBPS/content.opf").async("string");
  assert.match(opf, /<dc:language>en<\/dc:language>/);
});

test("makeMarkdown writes properties, note and local image links", async () => {
  const c = await prepareContent(extracted, { includeImages: true });
  const md = makeMarkdown(c, meta, { tags: ["ai", "reading"], note: "Line 1\nLine 2", clipType: "article", localImages: true });
  assert.match(md, /^---\ntitle: My Title\nsource: "https:\/\/site.test\/post\?a=1&b=2"\nauthor:\n  - Ann\nsite: Site\n/);
  assert.match(md, /tags:\n  - ai\n  - reading\n---\n/);
  assert.match(md, /> \[!note\] My note\n> Line 1\n> Line 2/);
  assert.match(md, /## Part 1/);
  assert.match(md, /!\[A\]\(images\/img-001.png\)/);
  assert.match(md, /\[good link\]\(https:\/\/ok.test\/\)/);
});

test("makeMarkdown links to the original images when they are not saved", async () => {
  const c = await prepareContent(extracted, { includeImages: true });
  const md = makeMarkdown(c, meta, { tags: [], note: "", clipType: "article", localImages: false });
  assert.match(md, /!\[A\]\(https:\/\/site.test\/a.png\)/);
});

test("images on the local network are only fetched for intranet pages; cookies only same-site", () => {
  const pub = "https://news.test/story";
  assert.equal(imageFetchPolicy("http://192.168.1.1/apply.cgi?x=1", pub).allowed, false);
  assert.equal(imageFetchPolicy("http://127.0.0.1:27123/vault/", pub).allowed, false);
  assert.equal(imageFetchPolicy("http://[::1]/x.png", pub).allowed, false);
  assert.equal(imageFetchPolicy("http://router/x.png", pub).allowed, false);
  assert.equal(imageFetchPolicy("file:///C:/secret.png", pub).allowed, false);
  assert.deepEqual(imageFetchPolicy("https://news.test/a.png", pub), { allowed: true, credentials: "include" });
  assert.deepEqual(imageFetchPolicy("https://bank.test/a.png", pub), { allowed: true, credentials: "omit" });
  assert.equal(imageFetchPolicy("http://10.0.0.5/chart.png", "http://wiki.corp.local/page").allowed, true);
});

test("Markdown can't smuggle Templater, Dataview or HTML into Obsidian", async () => {
  const evil = {
    url: "https://evil.test/",
    contentHtml: `<p>&lt;%* require('child_process') %&gt; and &lt;img src=https://evil.test/t&gt;</p>
      <p><code>$=dv.view()</code> <code>= this.file</code></p><pre><code>&lt;% tp.x %&gt;</code></pre>`,
  };
  const c = await prepareContent(evil, { includeImages: false });
  const md = makeMarkdown(c, { title: "Hi\n```dataviewjs\nrun()", url: evil.url }, { tags: [], clipType: "article", localImages: false });
  assert.doesNotMatch(md, /<%/);
  assert.doesNotMatch(md, /<img/);
  assert.doesNotMatch(md, /`\$?=/);
  assert.doesNotMatch(md, /^```dataviewjs/m);
  assert.match(md, /^# Hi .*run\(\)$/m); // title stays one heading line
  assert.equal(neutraliseMarkdown("```dataviewjs\nx\n```").startsWith("```\u200Bdataviewjs"), true);
});
