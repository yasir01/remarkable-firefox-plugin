import { test } from "node:test";
import assert from "node:assert/strict";
import { ObsidianClient, vaultUrl } from "../src/lib/obsidian.js";

function fakeVault({ existing = [], key = "K", down = false } = {}) {
  const files = new Map(existing.map((p) => [p, "x"]));
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url, init });
    if (down) throw new TypeError("NetworkError when attempting to fetch resource.");
    const u = new URL(url);
    const authed = init.headers?.Authorization === `Bearer ${key}`;
    if (u.pathname === "/") return Response.json({ status: "OK", authenticated: authed, versions: { self: "3.2.0" } });
    if (!authed) return new Response("", { status: 401 });
    const path = decodeURIComponent(u.pathname.replace(/^\/vault\//, ""));
    if (init.method === "PUT") {
      if (files.has(path) && init.headers["If-None-Match"] === "*") return new Response("", { status: 412 });
      files.set(path, init.body);
      return new Response(null, { status: 204 });
    }
    const isDir = path.endsWith("/");
    const found = isDir ? [...files.keys()].some((p) => p.startsWith(path)) : files.has(path);
    return found ? Response.json({ files: [] }) : new Response("", { status: 404 });
  };
  return { files, calls, fetch };
}

test("vaultUrl encodes each segment", () => {
  assert.equal(vaultUrl("https://127.0.0.1:27124/", "raw/2026 Café #1/clip.md"), "https://127.0.0.1:27124/vault/raw/2026%20Caf%C3%A9%20%231/clip.md");
  assert.equal(vaultUrl("http://h", "raw/x", { dir: true }), "http://h/vault/raw/x/");
});

test("test() checks the key", async () => {
  const v = fakeVault();
  assert.equal((await new ObsidianClient({ baseUrl: "https://127.0.0.1:27124", apiKey: "K", fetch: v.fetch }).test()).pluginVersion, "3.2.0");
  await assert.rejects(new ObsidianClient({ baseUrl: "https://127.0.0.1:27124", apiKey: "bad", fetch: v.fetch }).test(), (e) => e.kind === "unauthorized");
  await assert.rejects(new ObsidianClient({ baseUrl: "https://127.0.0.1:27124", apiKey: "", fetch: v.fetch }).test(), (e) => e.kind === "unauthorized");
});

test("writeClip writes every file without overwriting, picking a free folder", async () => {
  const v = fakeVault({ existing: ["raw/2026-12-19 1432 T/clip.md"] });
  const ob = new ObsidianClient({ baseUrl: "https://127.0.0.1:27124", apiKey: "K", fetch: v.fetch });
  const dir = await ob.writeClip("raw", "2026-12-19 1432 T", [
    { name: "clip.md", data: "# T", mime: "text/markdown" },
    { name: "images/img-001.png", data: new Uint8Array([1]), mime: "image/png" },
  ]);
  assert.equal(dir, "raw/2026-12-19 1432 T (2)");
  assert.equal(v.files.get("raw/2026-12-19 1432 T (2)/clip.md"), "# T");
  assert.ok(v.files.has("raw/2026-12-19 1432 T (2)/images/img-001.png"));
  const puts = v.calls.filter((c) => c.init.method === "PUT");
  assert.ok(puts.every((c) => c.init.headers["If-None-Match"] === "*"));
  assert.equal(puts[0].init.headers["Content-Type"], "text/markdown; charset=utf-8");
  assert.equal(puts[1].init.headers["Content-Type"], "application/octet-stream");
});

test("Obsidian closed is reported as offline", async () => {
  const v = fakeVault({ down: true });
  const ob = new ObsidianClient({ baseUrl: "https://127.0.0.1:27124", apiKey: "K", fetch: v.fetch });
  await assert.rejects(ob.writeClip("raw", "x", []), (e) => e.kind === "offline" && /accept its certificate/.test(e.message));
});

test("a file that already exists is refused, not overwritten", async () => {
  const v = fakeVault({ existing: ["raw/a.md"] });
  const ob = new ObsidianClient({ baseUrl: "http://127.0.0.1:27123", apiKey: "K", fetch: v.fetch });
  await assert.rejects(ob.put("raw/a.md", "new", "text/markdown"), (e) => e.kind === "exists");
  assert.equal(v.files.get("raw/a.md"), "x");
});

test("the API key is only ever sent to this computer", async () => {
  const { checkObsidianUrl, ObsidianClient: C } = await import("../src/lib/obsidian.js");
  for (const ok of ["https://127.0.0.1:27124", "http://localhost:27123", "https://[::1]:27124"]) assert.ok(checkObsidianUrl(ok));
  for (const bad of ["https://evil.test:27124", "https://127.0.0.1.evil.test", "file:///x", "nonsense"]) {
    assert.throws(() => checkObsidianUrl(bad), /computer|valid/);
  }
  let called = false;
  const c = new C({ baseUrl: "https://evil.test", apiKey: "K", fetch: async () => { called = true; } });
  await assert.rejects(c.test());
  assert.equal(called, false);
});
