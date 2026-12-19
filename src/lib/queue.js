// Clips waiting for Obsidian to be opened. Kept in IndexedDB (it stores binary images well), in the
// extension's own storage. Flushed on a timer, on the next clip, and with "Save now" in the options.

const DB = "clip-queue";
const STORE = "clips";

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id", autoIncrement: true });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const result = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(result?.result ?? result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  } finally {
    db.close();
  }
}

/** @param {{title: string, folder: string, clipName: string, files: {name, data, mime}[]}} clip */
export function enqueue(clip) {
  return tx("readwrite", (s) => s.add({ ...clip, queuedAt: new Date().toISOString() }));
}

export function listQueued() {
  return tx("readonly", (s) => s.getAll());
}

export function removeQueued(id) {
  return tx("readwrite", (s) => s.delete(id));
}

export async function queueCount() {
  return tx("readonly", (s) => s.count());
}

/**
 * Tries to write every queued clip with `write(clip)`. Stops at the first "offline" error (Obsidian
 * still closed) and keeps the rest. Other errors leave that clip queued and move on.
 * @returns {Promise<{saved: number, left: number, errors: string[]}>}
 */
export async function flushQueue(write) {
  const items = await listQueued();
  let saved = 0;
  const errors = [];
  for (const item of items) {
    try {
      await write(item);
      await removeQueued(item.id);
      saved++;
    } catch (e) {
      if (e.kind === "offline") break;
      errors.push(`${item.title}: ${e.message}`);
    }
  }
  return { saved, left: await queueCount(), errors };
}
