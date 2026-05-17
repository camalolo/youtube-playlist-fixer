/* ==========================================================================
   YouTube Playlist Fixer - Content Script
   Prevents AI suggestions from hijacking playlist playback order.
   ========================================================================== */

(function () {
  'use strict';

  // ── Configuration ──────────────────────────────────────────────────────
  const CONFIG = {
    OBSERVER_INTERVAL_MS: 5000,   // How often to re-enforce autonav disable
    VIDEO_END_CHECK_MS: 1000,     // How often to poll for video near-end
    REDIRECT_COOLDOWN_MS: 3000,   // Minimum time between redirects (prevents loops)
    VIDEO_END_THRESHOLD_S: 3,     // Seconds before video end to trigger next
    PANEL_POLL_ATTEMPTS: 20,      // Max attempts to find playlist panel
    PANEL_POLL_DELAY_MS: 500,     // Delay between panel poll attempts
  };

  // ── State ──────────────────────────────────────────────────────────────
  let enabled = true;
  let lastRedirectTime = 0;
  let endOfVideoHandled = false;
  let indicatorEl = null;

  const playlistState = {
    active: false,
    playlistId: null,
    playlistTitle: '',
    currentIndex: -1,
    totalVideos: 0,
    currentPosition: -1,
    videoIds: [],       // Ordered video IDs extracted from the playlist panel
    videoTitles: [],    // Parallel array of video titles
  };

  // ── Logging ────────────────────────────────────────────────────────────
  const LOG_PREFIX = '[PlaylistFixer]';

  function log(...args) {
    console.log(LOG_PREFIX, ...args);
  }

  function warn(...args) {
    console.warn(LOG_PREFIX, ...args);
  }

  // ── Storage ────────────────────────────────────────────────────────────
  function loadEnabledState() {
    try {
      const stored = localStorage.getItem('ytPlaylistFixer_enabled');
      if (stored !== null) {
        enabled = stored === 'true';
      }
    } catch (e) {
      // Default to enabled
    }
  }

  function saveEnabledState() {
    try {
      localStorage.setItem('ytPlaylistFixer_enabled', String(enabled));
    } catch (e) {
      // Ignore
    }
  }

  // ── URL Helpers ────────────────────────────────────────────────────────
  function getUrlParams() {
    const url = new URL(window.location.href);
    return {
      videoId: url.searchParams.get('v') || '',
      listId: url.searchParams.get('list') || '',
      index: parseInt(url.searchParams.get('index') || '-1', 10),
    };
  }

  function isInPlaylistMode() {
    return getUrlParams().listId !== '';
  }

  // ── Playlist Panel Parsing ─────────────────────────────────────────────
  function getTotalVideoCount() {
    try {
      const ytData = window.ytInitialData;
      const playlist = ytData?.contents?.twoColumnWatchNextResults?.playlist?.playlist;
      if (playlist && playlist.totalVideos) {
        return playlist.totalVideos;
      }
    } catch (e) {
      // Fall through
    }
    return null;
  }

  function parsePlaylistPanel() {
    const panel = document.querySelector('ytd-playlist-panel-renderer');
    if (!panel) return false;

    // Try to get playlist title
    const titleEl = panel.querySelector('#playlist-title');
    if (titleEl) {
      playlistState.playlistTitle = titleEl.textContent.trim();
    }

    // Try to get position and total from "89 / 882" in the panel header
    const indexMsg = panel.querySelector('span.index-message, yt-formatted-string.index-message');
    if (indexMsg) {
      const fractionMatch = indexMsg.textContent.match(/(\d+)\s*\/\s*(\d+)/);
      if (fractionMatch) {
        playlistState.currentPosition = parseInt(fractionMatch[1], 10);
        playlistState.totalVideos = parseInt(fractionMatch[2], 10);
      }
    }

    // Also try ytInitialData for total count (more reliable for large playlists)
    const ytTotal = getTotalVideoCount();
    if (ytTotal) {
      playlistState.totalVideos = ytTotal;
    }

    const items = panel.querySelectorAll('ytd-playlist-panel-video-renderer');
    if (items.length === 0) return false;

    const newVideoIds = [];
    const newVideoTitles = [];
    let newIndex = -1;

    items.forEach((item, index) => {
      const linkEl = item.querySelector('a#wc-endpoint') || item.querySelector('a');
      if (linkEl) {
        const href = linkEl.getAttribute('href') || '';
        const match = href.match(/[?&]v=([^&]+)/);
        if (match) {
          newVideoIds.push(match[1]);

          // Extract title
          const titleSpan = item.querySelector('#video-title');
          newVideoTitles.push(titleSpan ? titleSpan.textContent.trim() : '');

          if (item.hasAttribute('selected') || item.classList.contains('selected')) {
            newIndex = index;
          }
        }
      }
    });

    if (newVideoIds.length > 0) {
      playlistState.videoIds = newVideoIds;
      playlistState.videoTitles = newVideoTitles;
      if (newIndex >= 0) {
        playlistState.currentIndex = newIndex;
      }
      return true;
    }

    return false;
  }

  /**
   * Wait for the playlist panel to appear in the DOM (it's lazy-loaded).
   */
  async function waitForPlaylistPanel(timeout) {
    const attempts = CONFIG.PANEL_POLL_ATTEMPTS;
    const delay = CONFIG.PANEL_POLL_DELAY_MS;

    for (let i = 0; i < attempts; i++) {
      if (document.querySelector('ytd-playlist-panel-renderer')) {
        // Panel exists, try to parse it
        if (parsePlaylistPanel() && playlistState.videoIds.length > 0) {
          return true;
        }
      }
      await new Promise(r => setTimeout(r, delay));
    }
    return false;
  }

  // ── Autonav Control ────────────────────────────────────────────────────
  function disableAutonav() {
    if (!enabled || !playlistState.active) return;

    const player = document.querySelector('#movie_player');
    if (!player) return;

    try {
      // Method 1: setAutonav
      if (typeof player.setAutonav === 'function') {
        player.setAutonav(false);
      }
      // Method 2: setAutonavState
      if (typeof player.setAutonavState === 'function') {
        player.setAutonavState(false);
      }
      // Method 3: Manipulate the autonav button via DOM
      const autonavToggle = document.querySelector('.ytp-autonav-toggle-button');
      if (autonavToggle && autonavToggle.getAttribute('aria-checked') === 'true') {
        autonavToggle.click();
      }
    } catch (e) {
      // Silently ignore
    }
  }

  // ── Player API Helpers ─────────────────────────────────────────────────
  function getPlayerApi() {
    return document.querySelector('#movie_player');
  }

  function getPlayerPlaylistData() {
    const player = getPlayerApi();
    if (!player) return null;

    try {
      const pId = typeof player.getPlaylistId === 'function' ? player.getPlaylistId() : null;
      const pIndex = typeof player.getPlaylistIndex === 'function' ? player.getPlaylistIndex() : -1;
      const pList = typeof player.getPlaylist === 'function' ? player.getPlaylist() : null;
      return { playlistId: pId, index: pIndex, list: pList };
    } catch (e) {
      return null;
    }
  }

  // ── Navigation Enforcement ─────────────────────────────────────────────
  function getNextPlaylistVideo() {
    if (playlistState.currentIndex < 0 || playlistState.currentIndex >= playlistState.videoIds.length - 1) {
      return null; // End of playlist
    }
    return {
      videoId: playlistState.videoIds[playlistState.currentIndex + 1],
      index: playlistState.currentIndex + 1,
    };
  }

  function isVideoInPlaylist(videoId) {
    return playlistState.videoIds.includes(videoId);
  }

  /**
   * Build a YouTube watch URL for a specific playlist item.
   */
  function buildPlaylistUrl(videoId, index) {
    const url = new URL('https://www.youtube.com/watch');
    url.searchParams.set('v', videoId);
    url.searchParams.set('list', playlistState.playlistId);
    url.searchParams.set('index', String(index + 1)); // YouTube uses 1-based index
    return url.toString();
  }

  /**
   * Check if the current navigation is drifting from the playlist.
   * If so, redirect to the correct next playlist item.
   */
  function enforcePlaylistOrder() {
    if (!enabled || !playlistState.active) return;
    if (playlistState.videoIds.length === 0) return;

    const params = getUrlParams();
    if (!params.videoId || !params.listId) return;

    const now = Date.now();
    if (now - lastRedirectTime < CONFIG.REDIRECT_COOLDOWN_MS) return;

    // Update current index: find where we actually are
    const actualIndex = playlistState.videoIds.indexOf(params.videoId);

    if (actualIndex === -1) {
      // Video is NOT in the playlist — this is an AI suggestion / drift!
      const next = getNextPlaylistVideo();
      if (next) {
        warn('Detected playlist drift! Current video', params.videoId,
          'is not in playlist. Redirecting to', next.videoId);
        lastRedirectTime = now;
        window.location.href = buildPlaylistUrl(next.videoId, next.index);
        return;
      }
    } else {
      // Video IS in the playlist — update our index tracking
      playlistState.currentIndex = actualIndex;
    }

    lastKnownVideoId = params.videoId;
  }

  // ── End-of-Video Handler ───────────────────────────────────────────────
  function handleVideoEnd() {
    if (!enabled || !playlistState.active) return;
    if (endOfVideoHandled) return;

    const player = getPlayerApi();
    if (!player) return;

    try {
      const currentTime = typeof player.getCurrentTime === 'function' ? player.getCurrentTime() : 0;
      const duration = typeof player.getDuration === 'function' ? player.getDuration() : 0;

      if (duration > 0 && (duration - currentTime) < CONFIG.VIDEO_END_THRESHOLD_S) {
        endOfVideoHandled = true;
        log('Video ending soon. Ensuring next video follows playlist order.');

        // Use the player API to queue the next playlist video
        const next = getNextPlaylistVideo();
        if (next) {
          // Try using player API first
          if (typeof player.setPlaylist === 'function') {
            try {
              player.setPlaylist(playlistState.videoIds, next.index);
            } catch (e) {
              // Fall through to direct navigation
            }
          }

          // Also disable autonav one more time right before the switch
          disableAutonav();

          // Set a safety timeout: if after 5 seconds we haven't moved to the
          // correct next video, force-navigate.
          const expectedVideoId = next.videoId;
          setTimeout(() => {
            const currentParams = getUrlParams();
            if (currentParams.videoId !== expectedVideoId && isVideoInPlaylist(currentParams.videoId) === false) {
              warn('Post-video navigation went to wrong video. Correcting.');
              lastRedirectTime = 0; // Allow redirect immediately
              window.location.href = buildPlaylistUrl(expectedVideoId, next.index);
            }
          }, 5000);
        }
      }
    } catch (e) {
      // Ignore
    }
  }

  // ── Periodic End-of-Video Poll ─────────────────────────────────────────
  function startEndOfVideoPoll() {
    setInterval(() => {
      if (!enabled || !playlistState.active) return;

      const player = getPlayerApi();
      if (!player) return;

      try {
        const state = typeof player.getPlayerState === 'function' ? player.getPlayerState() : -1;
        // YouTube player states: 0 = ended, 1 = playing, 2 = paused, 3 = buffering
        if (state === 1) { // Playing
          handleVideoEnd();
        } else if (state === 0) { // Ended
          // Reset for next video
          endOfVideoHandled = false;
        }
      } catch (e) {
        // Ignore
      }
    }, CONFIG.VIDEO_END_CHECK_MS);
  }

  // ── Indicator Badge ────────────────────────────────────────────────────
  function createIndicator() {
    if (indicatorEl) return indicatorEl;

    const badge = document.createElement('div');
    badge.id = 'yt-playlist-fixer-badge';
    badge.className = 'ypf-badge';
    badge.innerHTML = `
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M12 2L3 7V12C3 17.25 6.75 21.5 12 22.5C17.25 21.5 21 17.25 21 12V7L12 2Z"
              fill="#4CAF50" stroke="#388E3C" stroke-width="1.5"/>
        <path d="M9 12.5L11 14.5L15.5 10" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
      <span class="ypf-badge-text">Playlist Protected</span>
    `;
    badge.title = 'YouTube Playlist Fixer is enforcing playlist order';

    document.body.appendChild(badge);
    indicatorEl = badge;
    return badge;
  }

  function updateIndicator() {
    if (!enabled || !playlistState.active) {
      removeIndicator();
      return;
    }

    let badge = indicatorEl || createIndicator();
    const total = playlistState.totalVideos || playlistState.videoIds.length;
    const pos = playlistState.currentPosition;
    const text = badge.querySelector('.ypf-badge-text');
    if (text) {
      if (total > 0 && pos > 0) {
        text.textContent = `${pos} / ${total} protected`;
      } else if (total > 0) {
        text.textContent = `Playlist Protected (${total} videos)`;
      } else {
        text.textContent = 'Playlist Protected';
      }
    }
    badge.classList.add('ypf-visible');
  }

  function removeIndicator() {
    if (indicatorEl) {
      indicatorEl.classList.remove('ypf-visible');
      // Don't remove from DOM entirely — just hide for smooth re-show
    }
  }

  // ── Main Flow ──────────────────────────────────────────────────────────
  async function onPlaylistModeDetected() {
    log('Playlist mode detected. Playlist ID:', playlistState.playlistId);

    // Wait for the playlist panel to load and parse it
    const found = await waitForPlaylistPanel();
    if (found) {
      log('Playlist parsed:', playlistState.videoIds.length, 'videos.',
        'Current index:', playlistState.currentIndex);
    } else {
      warn('Could not parse playlist panel. Will retry on next cycle.');
    }

    // Disable autonav
    disableAutonav();

    // Enforce playlist order (in case we landed on a drifted video)
    enforcePlaylistOrder();

    // Show indicator
    updateIndicator();
  }

  function onPlaylistModeExited() {
    log('Exited playlist mode.');
    playlistState.active = false;
    playlistState.playlistId = null;
    playlistState.playlistTitle = '';
    playlistState.currentIndex = -1;
    playlistState.videoIds = [];
    playlistState.videoTitles = [];
    endOfVideoHandled = false;
    removeIndicator();
  }

  // ── URL Change Detection ───────────────────────────────────────────────
  let lastUrl = '';

  function onUrlChange() {
    const currentUrl = window.location.href;
    if (currentUrl === lastUrl) return;
    log('URL changed from:', lastUrl);
    log('URL changed to:', currentUrl);
    lastUrl = currentUrl;

    // Reset end-of-video tracking on navigation
    endOfVideoHandled = false;

    const params = getUrlParams();

    if (params.listId) {
      const isNewPlaylist = playlistState.playlistId !== params.listId;
      playlistState.active = true;
      playlistState.playlistId = params.listId;

      if (isNewPlaylist) {
        onPlaylistModeDetected();
      } else {
        // Same playlist, different video — log the track change
        const prevIndex = playlistState.currentIndex;
        log('Same playlist, prevIndex:', prevIndex);
        parsePlaylistPanel();
        log('After parse, currentIndex:', playlistState.currentIndex);
        enforcePlaylistOrder();
        updateIndicator();

        if (playlistState.currentIndex !== prevIndex) {
          const next = getNextPlaylistVideo();
          log('Track changed → index', playlistState.currentIndex,
            '(next expected:', next ? next.index : 'end of playlist', ')');
        } else {
          log('Index unchanged, no track change logged');
        }
      }
    } else {
      if (playlistState.active) {
        onPlaylistModeExited();
      }
    }
  }

  // ── Event Listeners ────────────────────────────────────────────────────
  function setupListeners() {
    // YouTube's SPA navigation events
    document.addEventListener('yt-navigate-finish', () => {
      log('yt-navigate-finish');
      // Small delay to let the page settle
      setTimeout(onUrlChange, 300);
    });

    // Fallback: observe URL changes via MutationObserver
    const urlObserver = new MutationObserver(() => {
      const currentUrl = window.location.href;
      if (currentUrl !== lastUrl) {
        log('MutationObserver detected URL change');
        onUrlChange();
      }
    });

    if (document.body) {
      urlObserver.observe(document.body, { childList: true, subtree: true });
    }
  }

  // ── Periodic Maintenance ───────────────────────────────────────────────
  function startMaintenance() {
    // Periodically re-enforce autonav disable and re-parse playlist
    setInterval(() => {
      if (!enabled || !playlistState.active) return;

      disableAutonav();
      parsePlaylistPanel();
      updateIndicator();
    }, CONFIG.OBSERVER_INTERVAL_MS);

    // Also watch for the playlist panel being dynamically loaded
    const panelObserver = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (node.nodeName === 'YTD-PLAYLIST-PANEL-RENDERER' ||
              (node.querySelector && node.querySelector('ytd-playlist-panel-renderer'))) {
            if (playlistState.active && playlistState.videoIds.length === 0) {
              log('Playlist panel appeared in DOM, parsing...');
              parsePlaylistPanel();
              updateIndicator();
            }
          }
        }
      }
    });

    panelObserver.observe(document.body || document.documentElement, {
      childList: true,
      subtree: true,
    });
  }

  // ── Message Listener (from popup) ──────────────────────────────────────
  function setupMessageListener() {
    // Use storage events as a cross-context communication channel
    window.addEventListener('storage', (e) => {
      if (e.key === 'ytPlaylistFixer_enabled') {
        const newState = e.newValue === 'true';
        if (newState !== enabled) {
          enabled = newState;
          log('Extension', enabled ? 'enabled' : 'disabled', 'via popup');

          if (enabled && isInPlaylistMode()) {
            onUrlChange();
          } else if (!enabled) {
            removeIndicator();
          }
        }
      }
    });

    // Also listen for direct messages (for content script context)
    window.addEventListener('message', (event) => {
      if (event.source !== window) return;
      if (event.data && event.data.type === 'YPF_TOGGLE') {
        enabled = event.data.enabled;
        saveEnabledState();
        log('Extension', enabled ? 'enabled' : 'disabled');

        if (enabled && isInPlaylistMode()) {
          onUrlChange();
        } else if (!enabled) {
          removeIndicator();
        }
      }
    });
  }

  // ── Expose State for Popup ─────────────────────────────────────────────
  function exposeState() {
    // Write state to a DOM element the popup can read via chrome.scripting
    window.__ypf_state = {
      enabled,
      active: playlistState.active,
      playlistId: playlistState.playlistId,
      playlistTitle: playlistState.playlistTitle,
      currentIndex: playlistState.currentIndex,
      videoCount: playlistState.videoIds.length,
      videoIds: playlistState.videoIds,
    };
  }

  // Update exposed state periodically
  setInterval(exposeState, 1000);

  // ── Initialization ─────────────────────────────────────────────────────
  function init() {
    log('Initializing YouTube Playlist Fixer v1.0.0');

    loadEnabledState();
    lastUrl = window.location.href;

    setupListeners();
    setupMessageListener();

    // Initial check
    onUrlChange();

    // Start background maintenance
    startMaintenance();
    startEndOfVideoPoll();

    exposeState();
    log('Initialization complete. Enabled:', enabled);
  }

  // Start when DOM is ready
  if (document.body) {
    init();
  } else {
    document.addEventListener('DOMContentLoaded', init);
  }

})();
