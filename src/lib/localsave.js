// Saves a clip's files under Downloads/<folder>/<clip folder>/ with Firefox's downloads API only.
// No helper program: Firefox limits extensions to paths inside the Downloads folder.

/** Waits until a download finishes (or fails), then removes it from the download list (the file stays). */
function waitForDownload(id) {
  return new Promise((resolve, reject) => {
    const listener = (delta) => {
      if (delta.id !== id || !delta.state) return;
      if (delta.state.current === "complete") done(resolve);
      else if (delta.state.current === "interrupted") done(() => reject(new Error(delta.error?.current || "download interrupted")));
    };
    const done = (fn) => {
      browser.downloads.onChanged.removeListener(listener);
      fn();
    };
    browser.downloads.onChanged.addListener(listener);
    // It may already have finished before the listener was attached.
    browser.downloads.search({ id }).then(([item]) => {
      if (item?.state === "complete") done(resolve);
      else if (item?.state === "interrupted") done(() => reject(new Error(item.error || "download interrupted")));
    });
  });
}

/**
 * @param {string} folderPath  "raw/2026-12-19 1432 Title" (relative to Downloads)
 * @param {{name: string, data: Uint8Array|string, mime: string}[]} files  name may contain "images/…"
 * @returns {Promise<string[]>} the paths written
 */
export async function saveFiles(folderPath, files) {
  const written = [];
  for (const f of files) {
    const blob = new Blob([f.data], { type: f.mime });
    const url = URL.createObjectURL(blob);
    try {
      const id = await browser.downloads.download({
        url,
        filename: `${folderPath}/${f.name}`,
        saveAs: false,
        conflictAction: "uniquify", // never overwrite: Firefox adds a number
      });
      await waitForDownload(id);
      const [item] = await browser.downloads.search({ id });
      written.push(item?.filename || `${folderPath}/${f.name}`);
      await browser.downloads.erase({ id }); // tidy the download list; the file is kept
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  return written;
}
