# reMarkable Web Clipper (Firefox)

Clip web pages from Firefox to your reMarkable tablet, through your **reMarkable Connect** cloud, and to a local **Obsidian raw folder**, or to both at once.

| Clip type | Sent as | Notes |
| --- | --- | --- |
| Article | EPUB (or PDF) | Clean text through Mozilla Readability, with images |
| Selection | EPUB (or PDF) | Only what you highlighted |
| Visible area | PDF | Screenshot of what is on screen |
| Full page | PDF | The whole scrolling page as it looks, cut into pages at gaps between lines |

Works in Firefox 128 or later on **Windows and macOS** (and Linux). The code has no platform-specific parts. File names are cleaned to satisfy both Windows and macOS rules, and the icons are PNGs so they show in macOS notifications.

## Install (development)

```
npm install
npm run vendor      # copies Readability, Turndown, JSZip and jsPDF into src/vendor
node scripts/icons.mjs   # only if you change src/icons/icon.svg
npm start           # opens a test Firefox with the extension loaded
```

Or, in your own Firefox: open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…** and pick `src/manifest.json`. A temporary add-on is removed when Firefox restarts.

## Install permanently (signed .xpi)

Release Firefox only installs add-ons that Mozilla has signed. Signing as **unlisted** is free and automatic. The add-on is not listed in the store, and you install the signed file yourself on each computer.

1. Sign in at https://addons.mozilla.org, then open **Tools → Manage API Keys** (https://addons.mozilla.org/developers/addon/api/key/) and generate credentials. You get a JWT issuer and a JWT secret. Treat the secret like a password: don't commit it or paste it into chats.
2. In a terminal in this folder, set them for this session only and sign:

   Windows (PowerShell):
   ```
   $env:WEB_EXT_API_KEY = "user:12345:678"      # your JWT issuer
   $env:WEB_EXT_API_SECRET = Read-Host "JWT secret"
   npm run build
   npm run sign
   ```
   macOS (Terminal):
   ```
   export WEB_EXT_API_KEY="user:12345:678"
   read -s WEB_EXT_API_SECRET && export WEB_EXT_API_SECRET
   npm run build && npm run sign
   ```
3. Mozilla's automatic review usually takes a few minutes. The signed `.xpi` lands in `dist/`.
4. On each computer, open `about:addons`, click ⚙ → **Install Add-on From File…** and pick the `.xpi`. Do the same with each new version, after raising `version` in `src/manifest.json` (Mozilla won't sign the same version twice).

The add-on keeps the same ID (`{c91dc24a-461e-403f-b9b6-8e2aebb435ea}`), so the helper program keeps working with the signed version.

## Set up

1. Click the toolbar icon, then **Options**.
2. **Pair with reMarkable:** open <https://my.remarkable.com/device/browser/connect>, copy the 8-letter code, paste it in and click **Pair**. The extension keeps a device token in `browser.storage.local`. It is never synced and never shown again. Unpair in the options, and remove the device at my.remarkable.com if needed.
3. Choose your default destinations, format and local folder.

Shortcuts: **Alt+Shift+R** opens the clipper, and **Alt+Shift+K** sends the article right away with your defaults. On a Mac these are **⌥ Option+⇧ Shift+R** and **⌥ Option+⇧ Shift+K**. You can also right-click a page and choose **Send article**, **Send full page** or **Send selection**. To change either shortcut, go to Options → **Keyboard shortcuts**, click the box and press the keys you want.

## Local saving (Obsidian)

Each clip goes in its own folder, `<date> <time> <title>/`, containing:

- `clip.md`: Markdown with Obsidian properties (`title`, `source`, `author`, `site`, `published`, `created`, `clip_type`, `description`, `tags`). Your note from the popup appears as a `[!note]` callout.
- `images/`: local copies of the article's images, linked from `clip.md`.
- `source.html`: the raw page HTML, unchanged.
- `<title>.epub` / `<title>.pdf`: a copy of what went to the tablet.

Choose **how** files are saved in Options → *Saving to Obsidian / your computer*. Nothing is ever overwritten: if a clip folder already exists, a number is added to the new one.

If the plugin or helper fails, the clip can be saved to the Downloads folder instead, with a notice saying so. This is on by default.

### Method 1: Obsidian plugin (recommended for several computers)

Obsidian writes the files, using the open-source **Local REST API** community plugin (github.com/coddingtonbear/obsidian-local-rest-api). Nothing is installed in Windows or macOS themselves.

1. In Obsidian: Settings → Community plugins → Browse → **Local REST API** → Install → Enable.
2. In its settings, copy the **API key**.
3. In the extension's options, choose *Obsidian plugin*, paste the key, and set the vault folder (default `raw`).
4. The plugin uses HTTPS with its own certificate at `https://127.0.0.1:27124`. Open that address once in a Firefox tab and accept the warning, so Firefox trusts it. Alternatively, turn on the plugin's *non-encrypted (HTTP) server* and use `http://127.0.0.1:27123`. That address only accepts connections from your own computer.
5. Click **Test connection**.

Obsidian must be open to save. If it's closed, the clip is kept inside the extension and saved automatically when Obsidian is reachable: checked every 5 minutes, on your next clip, or when you click **Save now** in the options. The toolbar tooltip shows how many clips are waiting. Or choose to save to Downloads instead.

The API key gives full access to your vault, so treat it like a password. The extension stores it only in Firefox's local extension storage and never shows it again.

### Method 2: Helper program (any folder, Obsidian open or not)

`rmclip-helper` is a small Go program, with its source in `helper/`. Firefox starts it only when this extension saves a clip.

- It never uses the network.
- It writes only inside the **allowed folders** you give it when you install it. The extension chooses a folder, but the helper refuses anything outside the allowed ones, including `..` tricks and links that point elsewhere.
- It never overwrites a file.

**Get the program:** download the file for your system from the [latest release](https://github.com/yasir01/remarkable-firefox-plugin/releases/latest) (check it against `SHA256SUMS.txt`), or build it yourself with Go 1.22+ (`npm run build:helper`, or `go build` in `helper/`):

| System | File |
| --- | --- |
| Windows (most PCs) | `rmclip-helper-windows-amd64.exe` |
| Windows on ARM | `rmclip-helper-windows-arm64.exe` |
| Mac with Apple silicon (M1 or later) | `rmclip-helper-darwin-arm64` |
| Intel Mac | `rmclip-helper-darwin-amd64` |

**Install (once per computer, no admin rights).** Put the program somewhere permanent first, because Firefox remembers its location.

Windows, in Command Prompt or PowerShell:

```
mkdir "%LOCALAPPDATA%\rmclip-helper"
copy rmclip-helper-windows-amd64.exe "%LOCALAPPDATA%\rmclip-helper\rmclip-helper.exe"
"%LOCALAPPDATA%\rmclip-helper\rmclip-helper.exe" install --allow "D:\Obsidian\Vault\raw"
```

macOS, in Terminal:

```
mkdir -p ~/Applications/rmclip-helper
cp rmclip-helper-darwin-arm64 ~/Applications/rmclip-helper/rmclip-helper
chmod +x ~/Applications/rmclip-helper/rmclip-helper
xattr -d com.apple.quarantine ~/Applications/rmclip-helper/rmclip-helper 2>/dev/null
~/Applications/rmclip-helper/rmclip-helper install --allow "$HOME/Obsidian/Vault/raw"
```

macOS blocks programs from unidentified developers. The `xattr` line removes the "downloaded" mark that triggers this. If macOS still refuses, allow it in System Settings → Privacy & Security, or build it on that Mac with Go. If your vault is in iCloud Drive, Documents or Desktop, macOS may ask to give Firefox access the first time.

Then, in the extension's options, choose *Helper program*, enter the full path of the folder to save clips to (the allowed folder or a folder inside it), and click **Test helper**.

What `install` does:
- **Windows:** writes `%APPDATA%\rmclip-helper\config.json` (the allowed folders) and `rmclip_helper.json` (Firefox's manifest for the helper), and sets the registry value `HKCU\Software\Mozilla\NativeMessagingHosts\rmclip_helper` pointing at the manifest.
- **macOS:** writes `~/Library/Application Support/rmclip-helper/config.json` and `~/Library/Application Support/Mozilla/NativeMessagingHosts/rmclip_helper.json`.

Commands:
- `rmclip-helper install --allow <folder> [--allow <folder> …]`: run again to change the allowed folders, or after moving the program.
- `rmclip-helper status`: shows the setup.
- `rmclip-helper uninstall`: removes the registration and config. Then you can delete the program.

### Method 3: Downloads folder (nothing to install)

Clips are saved to `Downloads/<folder>/`, with the folder name set in the options (default `raw`). Firefox only lets extensions save inside Downloads, so to land clips in your vault, make that folder a link once:

- **Windows** (Command Prompt): `mklink /J "%USERPROFILE%\Downloads\raw" "D:\path\to\Vault\raw"`. To remove the link later: `rmdir "%USERPROFILE%\Downloads\raw"`. This removes only the link, not your vault folder.
- **macOS** (Terminal): `ln -s "$HOME/path/to/Vault/raw" "$HOME/Downloads/raw"`. To remove the link later: `rm "$HOME/Downloads/raw"` (no trailing slash).

`Downloads/raw` must not exist before you make the link. I haven't yet tested this link setup with Firefox.

## Security and privacy

- **Secrets stay on your computer.** The reMarkable tokens and the Obsidian API key are kept in Firefox's local extension storage, never synced, never shown back in the options page, and only sent to reMarkable's own HTTPS servers or to Obsidian on this computer. No keys are built into the code.
- **Only the extension's own pages can control it.** Web pages and scripts injected into pages can't start a clip, change settings or read anything back.
- **Obsidian address is limited to this computer** (`127.0.0.1`, `localhost` or `[::1]`), so the API key can't be sent anywhere else by mistake.
- **Clipped text stays text in Obsidian.** Code that Obsidian plugins would run (Templater `<% … %>`, Dataview `= …`/`$= …` and `dataviewjs` blocks) and raw HTML from the page are broken up or escaped, in case you have those plugins set to run on new notes.
- **Images:** the extension won't download images on this computer or your local network (router, local apps) unless the page you're clipping is itself on your network. It only sends cookies to the page's own site. Up to 120 download attempts per clip.
- **`source.html` is off by default.** On sites you're logged in to, the raw page can contain session tokens and personal data.
- **Helper program** writes only inside the folders you allowed at install, never overwrites a file, refuses links that point outside those folders, and only writes clip file types (`.md .html .pdf .epub` and images), never programs or shortcuts.
- **Full-page clips** stop after about 60,000 pixels of page height, so an endless page can't stall the extension.

## Things to know

- **Unofficial API.** The reMarkable cloud API is reverse-engineered (as rmapi does it, see `src/lib/remarkable.js`). reMarkable can change it without notice, and if uploads start failing, that module is the place to fix. Pairing uses the device type `browser-chrome`, the only browser type reMarkable accepts.
- **No folder choice on the tablet.** reMarkable's upload API stopped accepting a target folder in 2025, so clips land in **My files**. Moving them into a folder automatically would mean editing the cloud's sync tree directly, which this version does not do.
- **Text PDFs use built-in PDF fonts**, which cover Western European characters only. For other scripts, use EPUB or a full-page clip.
- Firefox doesn't let extensions run on `about:` pages, addons.mozilla.org or some other protected pages.
- Image downloads are capped at 60 per clip (120 attempts) and 10 MB each. WebP, AVIF and SVG images are converted to JPEG so the tablet can show them.

## Development

```
npm test        # unit tests (Node test runner + jsdom)
npm run test:helper    # helper tests (needs Go)
npm run build:helper   # helper binaries into dist/helper (needs Go)
npm run lint    # web-ext lint (the only warnings are from the vendored libraries)
```

```
src/
  manifest.json, background.html, background.js   event page: menus, shortcut, clip pipeline
  lib/remarkable.js    cloud pairing, tokens, upload
  lib/article.js       HTML cleanup, image download, EPUB / text PDF / Markdown
  lib/capture.js       visible and full-page screenshots → PDF
  lib/slicer.js        where to cut tall screenshots into pages
  lib/epub.js          EPUB 3 packaging
  lib/localsave.js     saving through the downloads API
  lib/obsidian.js      Obsidian Local REST API client
  lib/helper.js        native messaging client for rmclip-helper
  lib/queue.js         clips waiting for Obsidian (IndexedDB)
  content/             scripts injected into the page (read article, prepare full-page capture)
helper/                rmclip-helper (Go): safe folder writes over native messaging, install/uninstall
  popup/, options/     UI
```
