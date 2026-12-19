// reMarkable Connect cloud client.
//
// UNOFFICIAL API: reverse-engineered by the rmapi projects (github.com/ddvk/rmapi, rmapi-js).
// reMarkable can change it without notice; everything that talks to their servers lives here.
//
// Flow: one-time pairing code -> device token (stored, does not expire)
//       device token -> user token (short-lived, a few hours; cached until its JWT "exp")
//       user token -> POST /doc/v2/files (same upload the official "Read on reMarkable" extension uses)
//
// The upload API no longer accepts a parent folder, so documents land in the tablet's root ("My files").

export const AUTH_HOST = "https://webapp-prod.cloud.remarkable.engineering";
export const UPLOAD_HOST = "https://internal.cloud.remarkable.com";
export const PAIR_URL = "https://my.remarkable.com/device/browser/connect";

/** reMarkable only accepts a fixed list of device kinds; there is no Firefox value. */
const DEVICE_DESC = "browser-chrome";

export class RemarkableError extends Error {
  /** @param {"not-paired"|"bad-code"|"unauthorized"|"offline"|"rejected"|"server"} kind */
  constructor(kind, message, status) {
    super(message);
    this.name = "RemarkableError";
    this.kind = kind;
    this.status = status;
  }
}

function base64Utf8(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** Reads the "exp" claim (seconds) from a JWT without verifying it. */
export function jwtExpiry(token) {
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const json = JSON.parse(atob(part.padEnd(part.length + ((4 - (part.length % 4)) % 4), "=")));
    return typeof json.exp === "number" ? json.exp * 1000 : null;
  } catch {
    return null;
  }
}

export class RemarkableClient {
  /**
   * @param {object} opts
   * @param {() => Promise<object>} opts.load  reads {deviceToken, userToken} from storage
   * @param {(patch: object) => Promise<void>} opts.save  writes token fields to storage
   * @param {typeof fetch} [opts.fetch]
   * @param {() => number} [opts.now]
   */
  constructor({ load, save, fetch: f = globalThis.fetch.bind(globalThis), now = Date.now }) {
    this.load = load;
    this.save = save;
    this.fetch = f;
    this.now = now;
  }

  async #request(url, init) {
    let resp;
    try {
      resp = await this.fetch(url, init);
    } catch (e) {
      throw new RemarkableError("offline", `Could not reach reMarkable (${e.message}). Check your internet connection.`);
    }
    return resp;
  }

  /** Exchanges the one-time code from my.remarkable.com for a device token and stores it. */
  async pair(code) {
    const clean = String(code ?? "").trim().toLowerCase();
    if (!/^[a-z]{8}$/.test(clean)) {
      throw new RemarkableError("bad-code", "The pairing code is 8 letters, for example \"abcdefgh\".");
    }
    const deviceID = crypto.randomUUID();
    const resp = await this.#request(`${AUTH_HOST}/token/json/2/device/new`, {
      method: "POST",
      headers: { Authorization: "Bearer", "Content-Type": "application/json" },
      body: JSON.stringify({ code: clean, deviceDesc: DEVICE_DESC, deviceID }),
    });
    const text = (await resp.text()).trim();
    if (!resp.ok || !text) {
      throw new RemarkableError(
        "bad-code",
        `Pairing failed (HTTP ${resp.status}). The code may have expired; get a new one and try again.`,
        resp.status,
      );
    }
    await this.save({ deviceToken: text, deviceID, userToken: "", pairedAt: new Date(this.now()).toISOString() });
  }

  async unpair() {
    await this.save({ deviceToken: "", deviceID: "", userToken: "", pairedAt: "" });
  }

  /** Returns a valid user token, renewing it when it is missing or about to expire. */
  async userToken({ force = false } = {}) {
    const { deviceToken, userToken } = await this.load();
    if (!deviceToken) throw new RemarkableError("not-paired", "Not paired with reMarkable yet. Open the extension options to pair.");
    const exp = userToken ? jwtExpiry(userToken) : null;
    if (!force && userToken && exp && exp - this.now() > 5 * 60 * 1000) return userToken;

    const resp = await this.#request(`${AUTH_HOST}/token/json/2/user/new`, {
      method: "POST",
      headers: { Authorization: `Bearer ${deviceToken}` },
    });
    const text = (await resp.text()).trim();
    if (resp.status === 401 || resp.status === 403) {
      throw new RemarkableError("unauthorized", "reMarkable no longer accepts this pairing. Unpair and pair again in the options.", resp.status);
    }
    if (!resp.ok || !text) throw new RemarkableError("server", `reMarkable sign-in failed (HTTP ${resp.status}).`, resp.status);
    await this.save({ userToken: text });
    return text;
  }

  /**
   * Uploads a PDF or EPUB. Retries once with a fresh token on 401.
   * @param {string} visibleName name shown on the tablet
   * @param {Uint8Array|Blob} bytes
   * @param {"application/pdf"|"application/epub+zip"} mime
   * @returns {Promise<{docID: string, hash?: string}>}
   */
  async upload(visibleName, bytes, mime) {
    const send = async (token) =>
      this.#request(`${UPLOAD_HOST}/doc/v2/files`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": mime,
          "rm-meta": base64Utf8(JSON.stringify({ file_name: visibleName })),
          "rm-source": "RoR-Browser",
        },
        body: bytes,
      });

    let resp = await send(await this.userToken());
    if (resp.status === 401) resp = await send(await this.userToken({ force: true }));
    if (!resp.ok) {
      const detail = (await resp.text().catch(() => "")).slice(0, 200);
      throw new RemarkableError(
        resp.status >= 500 ? "server" : "rejected",
        `reMarkable rejected the upload (HTTP ${resp.status})${detail ? `: ${detail}` : ""}.`,
        resp.status,
      );
    }
    return resp.json().catch(() => ({}));
  }

  /** Checks pairing by getting a fresh user token. */
  async test() {
    await this.userToken({ force: true });
    return true;
  }
}
