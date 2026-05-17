# YouTube Playlist Fixer

Chrome extension that prevents YouTube's AI suggestions from hijacking playlist playback order.

## What it does

YouTube playlists gradually "drift" during long playback — the autoplay system injects AI-recommended tracks that aren't in your playlist. This extension enforces strict playlist order using a three-layer defense:

1. **Autonav disabling** — Repeatedly disables YouTube's autoplay system while a playlist is active
2. **Drift detection** — On every navigation, checks if the current video is in the playlist panel. If not (AI suggestion), immediately redirects to the correct next item
3. **End-of-video guard** — Pre-emptively disables autonav and sets a safety timeout when a video is ~3 seconds from ending

## Installation

1. Open `chrome://extensions/`
2. Enable **Developer mode**
3. Click **Load unpacked** → select this folder

## Usage

Just play a YouTube playlist — the extension activates automatically. A green shield badge appears confirming protection is active.

Click the extension icon in the toolbar to enable/disable.

## Development

```bash
npm install
npm run lint
npm run pack      # Builds .zip and .crx in dist/
npm run publish   # Tags release and publishes to GitHub
```
