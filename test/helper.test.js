import { test } from "node:test";
import assert from "node:assert/strict";
import { HelperSession, helperWriteClip, toBase64 } from "../src/lib/helper.js";

/** A fake native port that answers like rmclip-helper. */
function fakeConnect({ installed = true, refuse = null } = {}) {
  const sent = [];
  const connect = () => {
    const msgL = [];
    const discL = [];
    const port = {
      error: null,
      onMessage: { addListener: (f) => msgL.push(f) },
      onDisconnect: { addListener: (f) => discL.push(f) },
      postMessage(m) {
        sent.push(m);
        queueMicrotask(() => {
          if (!installed) {
            port.error = { message: "No such native application rmclip_helper" };
            discL.forEach((f) => f(port));
            return;
          }
          if (refuse && m.op === refuse) return msgL.forEach((f) => f({ id: m.id, ok: false, error: "outside the allowed folders" }));
          const extra = m.op === "makeDir" ? { dir: `${m.folder}/${m.name}` } : {};
          msgL.forEach((f) => f({ id: m.id, ok: true, ...extra }));
        });
      },
      disconnect() {},
    };
    return port;
  };
  return { connect, sent };
}

test("toBase64 handles text and large binaries", () => {
  assert.equal(toBase64("héllo"), Buffer.from("héllo").toString("base64"));
  const big = new Uint8Array(200_000).map((_, i) => i % 256);
  assert.equal(toBase64(big), Buffer.from(big).toString("base64"));
});

test("helperWriteClip makes the folder then writes each file", async () => {
  const f = fakeConnect();
  const dir = await helperWriteClip("D:/Vault/raw", "clip", [{ name: "clip.md", data: "# x" }], f.connect);
  assert.equal(dir, "D:/Vault/raw/clip");
  assert.deepEqual(f.sent.map((m) => m.op), ["makeDir", "write"]);
  assert.equal(f.sent[1].dir, "D:/Vault/raw/clip");
  assert.equal(Buffer.from(f.sent[1].data, "base64").toString(), "# x");
});

test("missing helper gives install instructions", async () => {
  const f = fakeConnect({ installed: false });
  await assert.rejects(helperWriteClip("D:/x", "c", [], f.connect), (e) => e.kind === "not-installed" && /install --allow/.test(e.message));
});

test("refusals from the helper are passed on", async () => {
  const f = fakeConnect({ refuse: "makeDir" });
  await assert.rejects(helperWriteClip("C:/Windows", "c", [], f.connect), (e) => e.kind === "refused" && /allowed folders/.test(e.message));
});

test("calls after the port closed fail cleanly", async () => {
  const s = new HelperSession(fakeConnect().connect);
  s.close();
  await assert.rejects(s.call("status"), (e) => e.kind === "not-installed");
});
