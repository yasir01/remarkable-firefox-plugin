// Client for the "Local REST API" Obsidian community plugin (github.com/coddingtonbear/obsidian-local-rest-api).
// Obsidian writes the files; this only asks over the local machine (127.0.0.1) with the plugin's API key.
//
//   GET  /                 status; `authenticated` tells whether the key is right
//   GET  /vault/<dir>/     lists a folder (404 if it doesn't exist)
//   PUT  /vault/<path>     writes a file; `If-None-Match: *` makes it fail (412) instead of overwriting

export class ObsidianError extends Error {
  /** @param {"offline"|"unauthorized"|"exists"|"rejected"} kind */
  constructor(kind, message, status) {
    super(message);
    this.name = "ObsidianError";
    this.kind = kind;
    this.status = status;
  }
}

/** Encodes each segment of a vault path for the URL, keeping the slashes. */
export function vaultUrl(base, path, { dir = false } = {}) {
  const enc = path
    .split("/")
    .filter(Boolean)
    .map((s) => encodeURIComponent(s))
    .join("/");
  return `${base.replace(/\/+$/, "")}/vault/${enc}${dir ? "/" : ""}`;
}

/** The Local REST API runs on this computer; refuse any other address so the key can't leave it. */
export function checkObsidianUrl(url) {
  let u;
  try { u = new URL(url); } catch { throw new ObsidianError("rejected", "The Obsidian address isn't a valid URL, e.g. https://127.0.0.1:27124"); }
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (!["http:", "https:"].includes(u.protocol) || !["127.0.0.1", "localhost", "::1"].includes(host)) {
    throw new ObsidianError("rejected", "For safety the Obsidian address must be on this computer (127.0.0.1 or localhost).");
  }
  return u;
}

export class ObsidianClient {
  /** @param {{baseUrl: string, apiKey: string, fetch?: typeof fetch}} opts */
  constructor({ baseUrl, apiKey, fetch: f = globalThis.fetch.bind(globalThis) }) {
    this.baseUrl = (baseUrl || "https://127.0.0.1:27124").trim();
    this.apiKey = (apiKey || "").trim();
    this.fetch = f;
  }

  async #request(url, init = {}) {
    checkObsidianUrl(this.baseUrl);
    try {
      return await this.fetch(url, { ...init, headers: { Authorization: `Bearer ${this.apiKey}`, ...(init.headers || {}) } });
    } catch {
      const https = this.baseUrl.startsWith("https:");
      throw new ObsidianError(
        "offline",
        `Can't reach Obsidian at ${this.baseUrl}. Check that Obsidian is open and the Local REST API plugin is on.` +
          (https ? " If it is, open that address in a Firefox tab once and accept its certificate." : ""),
      );
    }
  }

  /** Checks Obsidian is reachable and the API key is right. */
  async test() {
    if (!this.apiKey) throw new ObsidianError("unauthorized", "Enter the API key from Obsidian → Settings → Local REST API.");
    const resp = await this.#request(`${this.baseUrl.replace(/\/+$/, "")}/`);
    const body = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new ObsidianError("rejected", `Obsidian answered HTTP ${resp.status}.`, resp.status);
    if (!body.authenticated) throw new ObsidianError("unauthorized", "Obsidian rejected the API key. Copy it again from Obsidian → Settings → Local REST API.");
    return { pluginVersion: body.versions?.self, obsidianVersion: body.versions?.obsidian };
  }

  async exists(dirPath) {
    const resp = await this.#request(vaultUrl(this.baseUrl, dirPath, { dir: true }));
    if (resp.status === 401 || resp.status === 403) throw new ObsidianError("unauthorized", "Obsidian rejected the API key.", resp.status);
    return resp.ok;
  }

  async put(path, data, mime) {
    const resp = await this.#request(vaultUrl(this.baseUrl, path), {
      method: "PUT",
      headers: { "Content-Type": mime.startsWith("text/") ? `${mime}; charset=utf-8` : "application/octet-stream", "If-None-Match": "*" },
      body: data,
    });
    if (resp.ok) return;
    if (resp.status === 412) throw new ObsidianError("exists", `"${path}" already exists in the vault.`, 412);
    if (resp.status === 401 || resp.status === 403) throw new ObsidianError("unauthorized", "Obsidian rejected the API key.", resp.status);
    const detail = (await resp.text().catch(() => "")).slice(0, 200);
    throw new ObsidianError("rejected", `Obsidian could not save "${path}" (HTTP ${resp.status})${detail ? `: ${detail}` : ""}.`, resp.status);
  }

  /**
   * Writes one clip: picks a free folder name (adding " (2)"…), then each file.
   * @returns {Promise<string>} the vault path of the clip folder
   */
  async writeClip(folder, clipName, files) {
    let dir = "";
    for (let i = 1; i <= 50; i++) {
      const candidate = `${folder}/${i === 1 ? clipName : `${clipName} (${i})`}`;
      if (!(await this.exists(candidate))) {
        dir = candidate;
        break;
      }
    }
    if (!dir) throw new ObsidianError("exists", `Too many clips named "${clipName}".`);
    for (const f of files) await this.put(`${dir}/${f.name}`, f.data, f.mime);
    return dir;
  }
}
