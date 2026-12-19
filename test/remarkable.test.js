import { test } from "node:test";
import assert from "node:assert/strict";
import { RemarkableClient, RemarkableError, jwtExpiry, AUTH_HOST, UPLOAD_HOST } from "../src/lib/remarkable.js";

const jwt = (expSeconds) => `h.${Buffer.from(JSON.stringify({ exp: expSeconds })).toString("base64url")}.s`;

function setup(responses, stored = {}) {
  const store = { deviceToken: "", userToken: "", ...stored };
  const calls = [];
  const client = new RemarkableClient({
    load: async () => ({ ...store }),
    save: async (p) => Object.assign(store, p),
    now: () => 1_000_000_000_000,
    fetch: async (url, init) => {
      calls.push({ url, init });
      const r = responses.shift();
      if (r instanceof Error) throw r;
      return new Response(r.body ?? "", { status: r.status ?? 200 });
    },
  });
  return { client, store, calls };
}

test("jwtExpiry reads exp", () => {
  assert.equal(jwtExpiry(jwt(100)), 100_000);
  assert.equal(jwtExpiry("garbage"), null);
});

test("pair sends the code and stores the device token", async () => {
  const { client, store, calls } = setup([{ body: "DEVICE-TOKEN" }]);
  await client.pair(" ABCDEFGH ");
  assert.equal(calls[0].url, `${AUTH_HOST}/token/json/2/device/new`);
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.code, "abcdefgh");
  assert.equal(body.deviceDesc, "browser-chrome");
  assert.match(body.deviceID, /^[0-9a-f-]{36}$/);
  assert.equal(store.deviceToken, "DEVICE-TOKEN");
});

test("pair rejects malformed codes without a request", async () => {
  const { client, calls } = setup([]);
  await assert.rejects(client.pair("123"), (e) => e instanceof RemarkableError && e.kind === "bad-code");
  assert.equal(calls.length, 0);
});

test("pair reports a rejected code", async () => {
  const { client } = setup([{ status: 400, body: "" }]);
  await assert.rejects(client.pair("abcdefgh"), /Pairing failed \(HTTP 400\)/);
});

test("userToken is cached until close to expiry", async () => {
  const fresh = jwt(1_000_000_000 + 3600);
  const { client, calls } = setup([], { deviceToken: "D", userToken: fresh });
  assert.equal(await client.userToken(), fresh);
  assert.equal(calls.length, 0);
});

test("userToken renews an expired token", async () => {
  const { client, store, calls } = setup([{ body: "NEW" }], { deviceToken: "D", userToken: jwt(1_000_000_000 - 1) });
  assert.equal(await client.userToken(), "NEW");
  assert.equal(calls[0].init.headers.Authorization, "Bearer D");
  assert.equal(store.userToken, "NEW");
});

test("userToken without pairing fails clearly", async () => {
  const { client } = setup([]);
  await assert.rejects(client.userToken(), (e) => e.kind === "not-paired");
});

test("upload sends the right headers and retries once on 401", async () => {
  const { client, calls } = setup(
    [{ body: "U1" }, { status: 401 }, { body: "U2" }, { body: JSON.stringify({ docID: "abc", hash: "h" }) }],
    { deviceToken: "D" },
  );
  const r = await client.upload("Café ✓", new Uint8Array([1, 2]), "application/epub+zip");
  assert.deepEqual(r, { docID: "abc", hash: "h" });
  const up = calls[3];
  assert.equal(up.url, `${UPLOAD_HOST}/doc/v2/files`);
  assert.equal(up.init.headers.Authorization, "Bearer U2");
  assert.equal(up.init.headers["Content-Type"], "application/epub+zip");
  assert.equal(up.init.headers["rm-source"], "RoR-Browser");
  assert.deepEqual(JSON.parse(Buffer.from(up.init.headers["rm-meta"], "base64").toString("utf8")), { file_name: "Café ✓" });
});

test("upload maps network failure to offline", async () => {
  const { client } = setup([{ body: "U" }, new TypeError("NetworkError")], { deviceToken: "D" });
  await assert.rejects(client.upload("x", new Uint8Array(), "application/pdf"), (e) => e.kind === "offline");
});

test("upload reports a server rejection", async () => {
  const { client } = setup([{ body: "U" }, { status: 400, body: "bad file" }], { deviceToken: "D" });
  await assert.rejects(client.upload("x", new Uint8Array(), "application/pdf"), /HTTP 400\): bad file/);
});
