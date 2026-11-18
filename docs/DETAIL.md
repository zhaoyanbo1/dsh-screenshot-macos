# Composer screenshot

Bring native region capture into DeepSeek Harness: a screenshot button sits in the composer tool row (next to **+** and the permission picker). Drag a region and the image lands in the draft as an attachment, ready to send with a message.

![The screenshot button in the composer tool row](preview.png)

## Two modes

| Mode | What is captured | Shortcut |
| --- | --- | --- |
| Hide this window (default) | The screen below the DSH window — DSH itself is not in the shot | `⌃⌥⌘1` |
| Keep window visible | The whole screen as displayed, including the DSH window | `⌃⌥⌘2` |

- Click the main button to capture immediately with the current mode.
- Click the small arrow (or right-click the button) to open the mode menu. The choice is remembered in `localStorage`.
- Both modes also work from the global shortcuts while the window is focused.

## Interaction

- The screen dims and freezes; drag to select, `Return` to confirm, `Esc` / right-click / timeout to cancel.
- The live pixel size is shown while dragging; drags smaller than 8×8 points are ignored.
- The finished image goes into the composer through the same upload path as a pasted or dropped image, so thumbnails, previews and sending behave identically.
- Pressing the mouse button does not steal editor focus, and focus returns to DSH when the capture process exits.
- Errors (missing Screen Recording permission, no Swift compiler, timeout) appear in a notice above the button.

## How it works

Three parts, all inside this package; no external app:

1. **Host half `index.js`** (runs inside DSH) serves same-origin routes under `/dsh-screenshot-macos`:
   - `POST /capture` runs one capture (`{ "mode": "hide" | "keep" }`);
   - `GET /captures/<id>.png` returns the PNG, `GET /status` reports readiness;
   - `POST /diag` records client diagnostics, `GET /diag?lines=N` reads them back;
   - `POST /warmup` compiles the native helper ahead of time.
2. **Native helper `native/dsh-snip.swift`**: compiled on first use to `~/Library/Caches/dsh-screenshot-macos/dsh-snip` with `xcrun swiftc -O -parse-as-library`, and recompiled when the source changes.
   - ScreenCaptureKit freezes each display; one borderless, always-on-top panel per display draws the frozen image, the dim layer, the selection and the size badge.
   - "Hide this window" does not actually hide the window: it captures the content **below** the DSH window with `CGWindowListCreateImage(.optionOnScreenBelowWindow)`, so there is no hide animation to wait for and the window is never left hidden.
   - The selected region is cropped in pixels (points × backing scale factor) and written with `CGImageDestination`.
3. **Client half `client.js`** registers the button in the `conversation.input.left` slot and portals its menu and notices to `document.body`. It turns the PNG into a `File`, then calls `conversation.createDrafts(sessionId, [file], true)` and `inputActions.addAttachments(ids)`; it falls back to inserting `@<cache path>` text if that fails.

## Permissions

The first capture asks macOS for **Screen Recording** permission for DeepSeek Harness (System Settings → Privacy & Security → Screen Recording). Without it, capture fails with a notice.

**Accessibility** permission is not required.
