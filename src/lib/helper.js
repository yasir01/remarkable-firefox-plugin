// Client for rmclip-helper (helper/ in this repo), which Firefox starts through native messaging.
// The helper writes only inside the folders allowed in its own config; it refuses anything else.

export const HOST_NAME = "rmclip_helper";

export class HelperError extends Error {
  /** @param {"not-installed"|"refused"} kind */
  constructor(kind, message) {
    super(message);
    this.name = "HelperError";
    this.kind = kind;
  }
}

/** Base64 for native messaging (JSON can't carry raw bytes). Chunked so large images don't overflow the stack. */
export function toBase64(data) {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data instanceof Uint8Array ? data : new Uint8Array(data);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** One connection to the helper for one clip. Call close() when done. */
export class HelperSession {
  constructor(connectNative = (name) => browser.runtime.connectNative(name)) {
    this.port = connectNative(HOST_NAME);
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
    this.port.onMessage.addListener((msg) => {
      const p = this.pending.get(msg?.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.ok) p.resolve(msg);
      else p.reject(new HelperError("refused", `The helper refused: ${msg.error}`));
    });
    this.port.onDisconnect.addListener((port) => {
      this.closed = true;
      const reason = port.error?.message || "";
      const err = /no such native application|not found|manifest/i.test(reason) || !reason
        ? new HelperError("not-installed", "The helper program isn't installed for this Firefox user. Run: rmclip-helper install --allow <folder> (see the README).")
        : new HelperError("refused", `The helper stopped: ${reason}`);
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
    });
  }

  call(op, fields = {}) {
    if (this.closed) return Promise.reject(new HelperError("not-installed", "The helper is not running."));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.port.postMessage({ id, op, ...fields });
      } catch (e) {
        this.pending.delete(id);
        reject(new HelperError("not-installed", e.message));
      }
    });
  }

  close() {
    if (!this.closed) this.port.disconnect();
    this.closed = true;
  }
}

/** Status: version and allowed folders. */
export async function helperStatus(connectNative) {
  const s = new HelperSession(connectNative);
  try {
    return await s.call("status");
  } finally {
    s.close();
  }
}

/** Writes one clip into `folder` (an absolute path inside an allowed folder). Returns the clip folder's path. */
export async function helperWriteClip(folder, clipName, files, connectNative) {
  const s = new HelperSession(connectNative);
  try {
    const { dir } = await s.call("makeDir", { folder, name: clipName });
    for (const f of files) await s.call("write", { dir, path: f.name, data: toBase64(f.data) });
    return dir;
  } finally {
    s.close();
  }
}
