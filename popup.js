/* ==========================================================================
   YouTube Playlist Fixer - Popup Script
   ========================================================================== */

(function () {
  'use strict';

  const toggleEl = document.getElementById('toggle-enabled');
  const statusContainer = document.getElementById('status-container');

  // ── Load saved state ────────────────────────────────────────────────────
  async function loadState() {
    return new Promise((resolve) => {
      chrome.storage.local.get(['enabled'], (result) => {
        const enabled = result.enabled !== undefined ? result.enabled : true;
        resolve(enabled);
      });
    });
  }

  // ── Save state ─────────────────────────────────────────────────────────
  function saveState(enabled) {
    chrome.storage.local.set({ enabled });
  }

  // ── Query content script state from the active tab ─────────────────────
  async function queryTabState() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab || !tab.url || !tab.url.includes('youtube.com')) {
        return { isYouTube: false };
      }

      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => {
          return window.__ypf_state || null;
        },
      });

      const state = results?.[0]?.result;
      if (state) {
        return { isYouTube: true, ...state };
      }
      return { isYouTube: true };
    } catch (e) {
      return { isYouTube: false, error: true };
    }
  }

  // ── Send toggle to content script ──────────────────────────────────────
  async function sendToggle(enabled) {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab || !tab.url || !tab.url.includes('youtube.com')) return;

      // Inject localStorage update + postMessage for content script
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: (newEnabled) => {
          localStorage.setItem('ytPlaylistFixer_enabled', String(newEnabled));
          window.postMessage({ type: 'YPF_TOGGLE', enabled: newEnabled }, '*');
          // Update exposed state
          if (window.__ypf_state) {
            window.__ypf_state.enabled = newEnabled;
          }
        },
        args: [enabled],
      });
    } catch (e) {
      // Tab may not be ready
    }
  }

  // ── Render Status ──────────────────────────────────────────────────────
  function renderStatus(state) {
    if (!state.isYouTube) {
      statusContainer.innerHTML = `
        <div class="no-playlist">
          Navigate to YouTube to see playlist status
        </div>
      `;
      return;
    }

    if (!state.active) {
      statusContainer.innerHTML = `
        <div class="status-card">
          <div class="status-row">
            <span class="status-key">Status</span>
            <span class="status-value inactive">No playlist active</span>
          </div>
          <div class="status-row">
            <span class="status-key">Mode</span>
            <span class="status-value">Normal browsing</span>
          </div>
        </div>
      `;
      return;
    }

    const titleText = state.playlistTitle || state.playlistId || 'Unknown';
    const videoCount = state.videoCount || 0;
    const currentIndex = state.currentIndex >= 0 ? state.currentIndex + 1 : '?';

    statusContainer.innerHTML = `
      <div class="status-card">
        <div class="status-row">
          <span class="status-key">Status</span>
          <span class="status-value active">🛡️ Protecting Playlist</span>
        </div>
        <div class="status-row">
          <span class="status-key">Playlist</span>
          <span class="status-value" title="${escapeHtml(titleText)}">${escapeHtml(titleText)}</span>
        </div>
        <div class="status-row">
          <span class="status-key">Videos Protected</span>
          <span class="status-value">${videoCount}</span>
        </div>
        <div class="status-row">
          <span class="status-key">Now Playing</span>
          <span class="status-value">${currentIndex} of ${videoCount}</span>
        </div>
      </div>
    `;
  }

  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  // ── Event Listeners ────────────────────────────────────────────────────
  toggleEl.addEventListener('change', async () => {
    const enabled = toggleEl.checked;
    saveState(enabled);
    await sendToggle(enabled);

    // Refresh status display
    const state = await queryTabState();
    renderStatus(state);
  });

  // ── Initialize ─────────────────────────────────────────────────────────
  async function init() {
    const enabled = await loadState();
    toggleEl.checked = enabled;

    const state = await queryTabState();
    renderStatus(state);
  }

  init();
})();
