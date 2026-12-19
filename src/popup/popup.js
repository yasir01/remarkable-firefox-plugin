const $ = (id) => document.getElementById(id);

async function call(type, extra = {}) {
  const res = await browser.runtime.sendMessage({ type, ...extra });
  if (!res) throw new Error("The extension did not respond. Reload it in about:debugging and try again.");
  if (!res.ok) throw new Error(res.error || "Unknown error");
  return res.result;
}

function setStatus(text, cls = "") {
  $("status").textContent = text;
  $("status").className = cls;
}

const clipType = () => document.querySelector('input[name="clipType"]:checked').value;

function updateHints() {
  const t = clipType();
  const shot = t === "visible" || t === "fullpage";
  $("format").disabled = shot;
  $("formatHint").textContent = shot ? "Screenshots are always PDF" : $("format").value === "auto" ? "EPUB for text" : "";
  $("localExtras").hidden = !$("toLocal").checked;
}

async function init() {
  const [settings, info] = await Promise.all([call("getSettings"), call("pageInfo")]);
  $("title").textContent = info.title || "(no title)";
  $("url").textContent = info.url || "";
  $("format").value = settings.format;
  $("toRemarkable").checked = settings.sendToRemarkable;
  $("toLocal").checked = settings.saveLocal;
  $("notPaired").hidden = settings.paired;
  $("noPerm").hidden = await browser.permissions.contains({ origins: ["<all_urls>"] });
  if (info.hasSelection) $("selRadio").checked = true;
  else $("selRadio").disabled = true;
  if (info.restricted) {
    $("send").disabled = true;
    setStatus("Firefox doesn't let extensions clip this page.", "err");
  }
  updateHints();
}

document.addEventListener("change", updateHints);

$("send").addEventListener("click", async () => {
  $("send").disabled = true;
  setStatus("Starting…");
  try {
    const r = await call("clip", {
      request: {
        clipType: clipType(),
        format: $("format").value,
        toRemarkable: $("toRemarkable").checked,
        toLocal: $("toLocal").checked,
        tags: $("tags").value,
        note: $("note").value,
      },
    });
    setStatus(`Done: ${r.summary}`, "ok");
  } catch (e) {
    setStatus(e.message, "err");
  } finally {
    $("send").disabled = false;
  }
});

browser.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "progress") setStatus(msg.text);
});

for (const id of ["openOptions", "openOptions1", "openOptions2"]) {
  $(id).addEventListener("click", (e) => {
    e.preventDefault();
    browser.runtime.openOptionsPage();
    window.close();
  });
}

init().catch((e) => setStatus(e.message, "err"));
