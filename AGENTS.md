# YouTube Playlist Fixer Chrome Extension

Manifest V3 extension. Prevents YouTube's AI suggestions from hijacking playlist playback order by enforcing strict sequential playback, disabling autonav, and redirecting when the player drifts from the playlist.

## Commands

- **Lint:** `npm run lint` — ESLint with `unicorn` + `security` plugins; config in `release/config/eslint.config.mjs`
- **Pack:** `npm run pack` — builds `.zip` + `.crx` into `dist/` via `release/scripts/pack.mjs` (requires `../Chrome-Extension-Keys/key.pem` for CRX signing)
- **Install for dev:** Load unpacked from repo root in `chrome://extensions` with Developer Mode on

## Release Process

1. **Bump version** in `manifest.json` `"version"` field
2. **Commit** all changes, push to `main`
3. **Run:** `npm run publish` (or `bash ../release/scripts/tag_release.sh .`)
   - Compares manifest version vs latest git tag
   - If newer: creates tag `v{version}`, builds ZIP+CRX, creates GitHub Release with both artifacts
4. **Requirements:** `gh` CLI authenticated, private key at `../Chrome-Extension-Keys/key.pem`
5. **Never commit** `key.pem`

## Architecture

No bundler, no background service worker. Uses content scripts injected into YouTube pages + a popup UI.

```
content.js              <- IIFE injected into youtube.com pages; core playlist enforcement logic
popup.html              <- extension popup UI (dark theme, toggle + status display)
  |- popup.js           <- reads tab state, toggles enable/disable via chrome.scripting.executeScript
styles.css              <- injected into youtube.com alongside content.js (badge overlay styles)
icons/                  <- extension icons (16/48/128)
```

No `background.js`. No options page. No ES module imports.

## Key Patterns

- **Content script is the core** — `content.js` is a 622-line IIFE that detects playlist mode, parses the playlist panel DOM, disables autonav, and enforces sequential playback.
- **DOM-based playlist parsing** — `parsePlaylistPanel()` reads `ytd-playlist-panel-renderer` to extract video IDs, titles, and current position. No YouTube API calls.
- **Playlist drift detection** — `enforcePlaylistOrder()` compares the currently playing video against the expected next video in the playlist. If they differ, redirects to the correct video.
- **End-of-video interception** — `handleVideoEnd()` polls `currentTime` vs `duration` at 1-second intervals. When within threshold of video end, queues the next playlist video URL with a 5-second safety timeout.
- **Autonav disabling** — `disableAutonav()` calls the YouTube player API (`setAutonav(false)`, `setAutonavState(false)`) and clicks the autonav toggle button. Runs on a 5-second maintenance interval.
- **Visual indicator badge** — `createIndicator()` / `updateIndicator()` inject a fixed-position DOM badge (shield SVG + "Playlist Protected" / "N / M protected") into the YouTube page. Styled via `styles.css`.
- **Popup ↔ content script communication:**
  - **Read state:** popup uses `chrome.scripting.executeScript` to read `window.__ypf_state` from the active YouTube tab.
  - **Toggle:** popup injects a script that writes to `localStorage('ytPlaylistFixer_enabled')` and posts a `YPF_TOGGLE` message. Content script listens for both `storage` events and `window.postMessage`.
- **URL change detection** — listens for `yt-navigate-finish` custom event (primary) with a `MutationObserver` on `document.body` as fallback.
- **State exposure** — `exposeState()` writes current state to `window.__ypf_state` every second for the popup to read.
- **Maintenance loop** — `startMaintenance()` runs a 5-second interval: disables autonav, re-parses playlist panel, updates indicator. Also observes playlist panel DOM mutations.

## Key Patterns

- **Storage keys in `chrome.storage.local`:** `enabled` (boolean, defaults to `true`).
- **Content script also uses `localStorage`:** key `ytPlaylistFixer_enabled` — this is how the content script persists its own enabled state independently of `chrome.storage.local`.
- **CONFIG object** in content.js centralizes intervals (`MAINTENANCE_INTERVAL: 5000`, `STATE_EXPOSURE_INTERVAL: 1000`), thresholds, and poll settings.

## Gotchas

- **No bundler/transpiler** — plain JS loaded by Chrome. Don't use Node.js-only APIs.
- **`../release/` is a separate git repo** (`chrome-ext-release`) containing shared build tooling. Changes to build tooling go there.
- **CSP:** `script-src 'self'` — no inline scripts in HTML; all JS in separate files.
- **`sort -V` is broken on Windows** — if `tag_release.sh` version detection fails, tag manually.
- **No background service worker** — the extension is entirely content-script + popup. No persistent state across tab closures.
- **YouTube DOM is fragile** — selectors like `ytd-playlist-panel-renderer` and player API methods (`setAutonav`, `getPlayerResponse`) can break when YouTube updates their frontend. The extension relies on internal YouTube APIs and DOM structure that are not publicly documented.
- **Dual state persistence** — enabled state is stored in both `chrome.storage.local` (for popup) and `localStorage` (for content script). These can get out of sync.
- **Popup can only read state from active YouTube tab** — if no YouTube tab is focused, `queryTabState()` fails silently and the popup shows "no playlist" status.
- **`content.js` is a single 622-line IIFE** — no module splitting; all logic (config, state, DOM parsing, player control, UI indicator, event handling) lives in one file.
