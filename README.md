# dsh-screenshot-macos

[![license](https://img.shields.io/badge/license-MIT-4D6BFE)](LICENSE)
[![dsh](https://img.shields.io/badge/dsh-0.2.2--rc.3%2B-4D6BFE)](https://github.com/deepseek-ai/deepseek-harness)

> Not on npm: install from the Git spec (`github:zhaoyanbo1/dsh-screenshot-macos`), or add this repository's plugin index in **Plugins → Discover**. Typing the bare package name will 404.

A screenshot button for the [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) composer on macOS: drag-select any region of the screen and the image lands in the draft as an attachment, ready to send with your message.

![The screenshot button in the composer tool row](docs/preview.png)

## Why

Pasting a screenshot into an agent conversation is a normal part of asking a question about a UI, an error, or a chart — but it usually means switching to another capture app, saving a file, and hunting for it in a file picker. This plugin puts native region capture directly in the composer:

- **Two modes** — capture without the DSH window in the shot (default), or keep the window visible and capture it too.
- **Keyboard-first** — `⌃⌥⌘1` and `⌃⌥⌘2` start a capture from anywhere in the window.
- **No external app** — a small ScreenCaptureKit helper is compiled on first use and runs from the plugin's cache directory.
- **Same path as a paste** — the PNG becomes a real composer attachment, so thumbnails, previews, and sending behave exactly like a pasted image.
- **Local only** — no network requests, no telemetry, no upload service.

## Install

Requirements: **macOS 14 or newer**, **DeepSeek Harness 0.2.2-rc.3 or newer with a graphical client** (the button lives in the composer tool row, so the TUI has nowhere to put it), and the **Xcode Command Line Tools** (or Xcode) so the helper can be compiled on first use:

```sh
xcode-select --install
```

### Pick the profile you actually run

`dsh plugin --profile <name>` installs into one DSH profile directory. The package is **not published to npm**, so every command below installs from the Git spec. Pick the row matching your client:

| You use | Profile | Install command |
| --- | --- | --- |
| **DSH Desktop** (the macOS app) | `desktop` | `dsh plugin --profile desktop add github:zhaoyanbo1/dsh-screenshot-macos` |
| **dsh web** (browser) | `web` | `dsh plugin --profile web add github:zhaoyanbo1/dsh-screenshot-macos` |
| **TUI** (`dsh` in a terminal) | — | Not supported: without a composer tool row there is no button. |

Marketplace listings print one profile as a default — dsh.so shows the web command and dshsea defaults to a TUI snippet. Neither is a different plugin: only the profile directory differs, and TUI has no composer tool row, so ignore the TUI snippet and use the row for the client you actually run (the macOS app is `desktop`).

### From the Plugins page

1. Open **Plugins** in the DSH sidebar.
2. Choose **Add plugin** → **Install a third-party plugin**.
3. Enter `github:zhaoyanbo1/dsh-screenshot-macos` and confirm with **Install**.
4. Restart DeepSeek Harness if the page asks for it.
5. On the first capture, allow **Screen Recording** for DeepSeek Harness when macOS asks.

The bundle is enabled on install. If the button does not appear, check that the plugin is switched on in **Plugins → Installed** and restart.

### From the plugin market

The repository ships a format-1 index at `https://raw.githubusercontent.com/zhaoyanbo1/dsh-screenshot-macos/main/market/index.json`. Add it in **Plugins → Discover → Add index source**, then install and update from Discover. Versions install from a pinned Git commit of this repository, so no npm account is involved.

### From a local clone

Point **Add plugin → Install a third-party plugin** at the absolute path of a clone; edits load after a restart, which is the fastest loop while developing.

### Why dsh.so shows "L4 sandbox failed"

`package.json` declares `dsh.bundle.platforms: ["darwin"]`, so DSH itself refuses the install on a non-macOS host with `unsupported-platform`. dsh.so's L4 check runs the install inside a Windows sandbox, so it records a failed install for this plugin every time; its L1–L3 archive checks pass, and installing on a Mac works normally. Dropping the declaration would turn L4 green by letting Windows and Linux hosts install a bundle that cannot run there, so it stays declared.

## Usage

The button sits in the composer tool row, to the right of **+**. Click it to capture with the current mode; click the small arrow or right-click the button to switch modes.

| Mode | What ends up in the image | Shortcut |
| --- | --- | --- |
| **Capture without this window** (default) | The screen below the DSH window — DSH itself is not in the shot | `⌃⌥⌘1` |
| **Capture with window visible** | The screen as displayed, including the DSH window | `⌃⌥⌘2` |

The screen freezes and dims; drag a region, then press `Return` to confirm. `Esc`, a right-click, or a 5-minute timeout cancels. Drags smaller than 8×8 points are ignored as accidental clicks. The image is inserted into the draft, not sent — add your text and press send when ready.

## How it works

| Path | Role |
| --- | --- |
| `index.js` | Host half. Serves same-origin routes under `/dsh-screenshot-macos`, compiles and runs the native helper, keeps the last 20 captures. |
| `native/dsh-snip.swift` | The selector: ScreenCaptureKit freeze frame, one borderless panel per display, dim layer, selection, size badge, PNG export. |
| `client.js` | Client half. Registers the button in `conversation.input.left`, portals the menu and notices, turns the PNG into a composer attachment. |
| `cordis.patch.yml` | Bundle patch that inserts the plugin row. |

The helper is compiled once to `~/Library/Caches/dsh-screenshot-macos/dsh-snip` (`xcrun swiftc -O -parse-as-library`) and recompiled when `native/dsh-snip.swift` changes. "Without this window" captures the content *below* the DSH window with `CGWindowListCreateImage(.optionOnScreenBelowWindow)`, so the window is never actually hidden and there is no hide animation to wait for.

Read [docs/DETAIL.md](docs/DETAIL.md) for the full design, routes, and implementation notes.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| The button is missing | Enable the bundle in **Plugins → Installed**, then restart DSH. |
| "Screen Recording permission is required" | System Settings → Privacy & Security → Screen Recording → enable **DeepSeek Harness**, then relaunch the app. |
| "The capture helper is unavailable" | Install the Command Line Tools: `xcode-select --install`. The first capture can take 10–30 seconds while `swiftc` builds the helper. |
| The first capture is slow | Expected: the helper is compiled on first use. Later captures start in well under a second. |
| A region is black or empty | Some DRM-protected players and secure windows cannot be captured by ScreenCaptureKit. |
| Stale images or logs | Delete `~/Library/Caches/dsh-screenshot-macos/`; it is rebuilt on the next capture. |

Client diagnostics are appended to `~/Library/Caches/dsh-screenshot-macos/diag.log`; the Host also reports helper state at `GET /dsh-screenshot-macos/status`.

To remove the plugin, uninstall it on the **Plugins** page and optionally delete the cache directory above.

## Privacy

Screenshots are written to `~/Library/Caches/dsh-screenshot-macos/captures/` and served to the DSH web UI over a same-origin localhost route. The plugin makes no outbound network requests and collects no telemetry. Once you send a message, the image is handled by DSH like any other attachment.

## Development

```sh
git clone https://github.com/zhaoyanbo1/dsh-screenshot-macos.git
cd dsh-screenshot-macos

node --check index.js
node --check client.js
node scripts/check.mjs          # manifest, locales, docs, market index
node scripts/market-index.mjs   # regenerate market/index.json for a release
```

To compile the selector by hand:

```sh
xcrun swiftc -O -parse-as-library -o /tmp/dsh-snip native/dsh-snip.swift \
  -framework AppKit -framework ScreenCaptureKit -framework CoreGraphics \
  -framework ImageIO -framework UniformTypeIdentifiers -framework CoreText
```

Debug helpers, both opt-in:

- Start DSH with `DSH_SCREENSHOT_DEBUG=1` to let `POST /dsh-screenshot-macos/capture` accept a `debugRect` (`{x, y, width, height}`) and skip the interactive selection.
- With the web console open, `window.__dshScreenshot.run('hide' | 'keep')` re-runs a capture and `.report()` posts client diagnostics to the Host log.

## Plugin markets

This repository publishes a format-1 DSH plugin index:

```
https://raw.githubusercontent.com/zhaoyanbo1/dsh-screenshot-macos/main/market/index.json
```

Add it in **Plugins → Discover → Add index source**, then install and update from Discover. Each version installs from a pinned commit of this repository (`git+https://github.com/zhaoyanbo1/dsh-screenshot-macos.git#<sha>`), so publishing means pushing to GitHub — no npm account and no GitHub Pages site is involved. After pushing the code a release should pin, run `node scripts/market-index.mjs` and commit `market/index.json`.

The package is also prepared for the community [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) catalog.

## License

[MIT](LICENSE)
