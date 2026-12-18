/* global io, YT */

(() => {
  const SAMPLE_MP4_URL = 'https://media.w3.org/2010/05/sintel/trailer.mp4';
  const DRIFT_THRESHOLD_SECONDS = 2.0;

  const socket = io();

  // ==================== DOM ELEMENTS ====================
  const landingView = document.getElementById('landing-view');
  const roomView = document.getElementById('room-view');
  const landingAlert = document.getElementById('landing-alert');
  const displayNameInput = document.getElementById('display-name-input');
  const createRoomBtn = document.getElementById('create-room-btn');
  const joinRoomForm = document.getElementById('join-room-form');
  const roomCodeInput = document.getElementById('room-code-input');

  const activeRoomCodeEl = document.getElementById('active-room-code');
  const myRoleBadge = document.getElementById('my-role-badge');
  const inviteUrlSource = document.getElementById('invite-url-source');
  const copyInviteBtn = document.getElementById('copy-invite-btn');
  const copyInviteTip = document.getElementById('copy-invite-tip');
  const toggleSidebarBtn = document.getElementById('toggle-sidebar-btn');
  const toggleSidebarLabel = document.getElementById('toggle-sidebar-label');
  const leaveRoomBtn = document.getElementById('leave-room-btn');
  const roomWorkspace = document.getElementById('room-workspace');

  const videoLoaderForm = document.getElementById('video-loader-form');
  const videoUrlInput = document.getElementById('video-url-input');
  const loadVideoBtn = document.getElementById('load-video-btn');
  const sampleMp4Btn = document.getElementById('sample-mp4-btn');

  const videoStage = document.getElementById('video-stage');
  const emptyPlayerState = document.getElementById('empty-player-state');
  const emptyPlayerHint = document.getElementById('empty-player-hint');
  const youtubeWrap = document.getElementById('youtube-player-wrap');
  const html5Player = document.getElementById('html5-player');
  const viewerShield = document.getElementById('viewer-shield');
  const autoplayBanner = document.getElementById('autoplay-banner');
  const autoplayResumeBtn = document.getElementById('autoplay-resume-btn');

  const currentTimeLabel = document.getElementById('current-time-label');
  const durationLabel = document.getElementById('duration-label');
  const seekSlider = document.getElementById('seek-slider');
  const playPauseBtn = document.getElementById('play-pause-btn');
  const iconPlay = document.getElementById('icon-play');
  const iconPause = document.getElementById('icon-pause');
  const playPauseText = document.getElementById('play-pause-text');
  const rewindBtn = document.getElementById('rewind-btn');
  const forwardBtn = document.getElementById('forward-btn');
  const speedSelect = document.getElementById('speed-select');
  const viewerLockHint = document.getElementById('viewer-lock-hint');
  const syncStatusPill = document.getElementById('sync-status-pill');

  const muteBtn = document.getElementById('mute-btn');
  const iconUnmuted = document.getElementById('icon-unmuted');
  const iconMuted = document.getElementById('icon-muted');
  const volumeSlider = document.getElementById('volume-slider');
  const fullscreenBtn = document.getElementById('fullscreen-btn');

  const tabChat = document.getElementById('tab-chat');
  const tabParticipants = document.getElementById('tab-participants');
  const panelChat = document.getElementById('panel-chat');
  const panelParticipants = document.getElementById('panel-participants');
  const chatUnreadBadge = document.getElementById('chat-unread-badge');
  const participantsCountBadge = document.getElementById('participants-count-badge');

  const chatMessagesEl = document.getElementById('chat-messages');
  const chatForm = document.getElementById('chat-form');
  const chatInput = document.getElementById('chat-input');
  const hostControlsHint = document.getElementById('host-controls-hint');
  const participantsListEl = document.getElementById('participants-list');

  const toastRegion = document.getElementById('toast-region');
  const srAnnouncer = document.getElementById('sr-announcer');

  // ==================== CLIENT ROOM STATE ====================
  let currentRoomCode = '';
  let selfId = '';
  let currentRole = 'viewer'; // 'host' | 'cohost' | 'viewer'
  let participants = [];
  let unreadChatCount = 0;

  // Authoritative synced state reference from server
  let syncedState = {
    videoType: 'none',
    videoUrl: '',
    isPlaying: false,
    timestamp: 0,
    playbackRate: 1,
    receivedAt: Date.now()
  };

  // Active loaded source tracking to avoid reloading same URL unnecessarily
  let loadedSourceKey = '';
  let isUserSeeking = false;
  let localMuted = false;
  let localVolume = 100;

  // YouTube IFrame API state
  let ytApiReady = Boolean(window.YT && window.YT.Player);
  let ytPlayer = null;
  let ytPlayerReady = false;
  let pendingYouTubeVideoId = '';
  let ignoreYtEventsUntil = 0;

  // ==================== INITIALIZATION & URL PARAMS ====================
  const savedName = sessionStorage.getItem('watchtogether_display_name');
  if (savedName) {
    displayNameInput.value = savedName;
  }

  const initialParams = new URLSearchParams(window.location.search);
  const invitedRoomCode = initialParams.get('room');
  if (invitedRoomCode) {
    roomCodeInput.value = invitedRoomCode.trim().toUpperCase().slice(0, 6);
    showLandingNotice(
      `Invited to room ${roomCodeInput.value}. Enter your display name and click Join Room.`,
      false
    );
    displayNameInput.focus();
  }

  // Expose callback required by https://www.youtube.com/iframe_api
  window.onYouTubeIframeAPIReady = () => {
    ytApiReady = true;
    if (pendingYouTubeVideoId) {
      ensureYouTubePlayer(pendingYouTubeVideoId);
    }
  };

  // ==================== HELPERS ====================
  function canControl() {
    return currentRole === 'host' || currentRole === 'cohost';
  }

  function formatTime(seconds) {
    const safe = Math.max(0, Math.floor(Number(seconds) || 0));
    const hrs = Math.floor(safe / 3600);
    const mins = Math.floor((safe % 3600) / 60);
    const secs = safe % 60;
    if (hrs > 0) {
      return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    }
    return `${mins}:${String(secs).padStart(2, '0')}`;
  }

  function formatClockTime(epochMs) {
    try {
      return new Date(epochMs).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit'
      });
    } catch {
      return '';
    }
  }

  function getRoleLabel(role) {
    if (role === 'host') return 'Host';
    if (role === 'cohost') return 'Co-Host';
    return 'Viewer';
  }

  /**
   * Computes the expected current playback timestamp from the last server sync.
   */
  function getExpectedTimestamp() {
    if (syncedState.videoType === 'none') return 0;
    if (!syncedState.isPlaying) return syncedState.timestamp;
    const elapsedSeconds = Math.max(0, (Date.now() - syncedState.receivedAt) / 1000);
    return syncedState.timestamp + elapsedSeconds * syncedState.playbackRate;
  }

  /**
   * Extracts an 11-character YouTube video ID if the URL is a YouTube link.
   */
  function extractYouTubeId(rawUrl) {
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return null;
    }

    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    let candidate = '';

    if (host === 'youtu.be') {
      candidate = parsed.pathname.split('/').filter(Boolean)[0] || '';
    } else if (
      host === 'youtube.com' ||
      host === 'm.youtube.com' ||
      host === 'music.youtube.com' ||
      host === 'youtube-nocookie.com'
    ) {
      if (parsed.pathname === '/watch') {
        candidate = parsed.searchParams.get('v') || '';
      } else {
        const match = parsed.pathname.match(/^\/(?:embed|shorts|v|live)\/([a-zA-Z0-9_-]{11})/);
        if (match) {
          candidate = match[1];
        }
      }
    }

    return /^[a-zA-Z0-9_-]{11}$/.test(candidate) ? candidate : null;
  }

  /**
   * Classifies a user-entered URL into YouTube or direct HTML5 video.
   */
  function parseVideoInput(rawInput) {
    const trimmed = String(rawInput || '').trim();
    if (!trimmed) return null;

    let parsedUrl;
    try {
      parsedUrl = new URL(trimmed);
    } catch {
      return null;
    }

    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      return null;
    }

    const ytId = extractYouTubeId(trimmed);
    if (ytId) {
      return { videoType: 'youtube', videoUrl: trimmed, videoId: ytId };
    }

    return { videoType: 'html5', videoUrl: trimmed, videoId: '' };
  }

  function showLandingNotice(message, isError = true) {
    if (!message) {
      landingAlert.hidden = true;
      landingAlert.textContent = '';
      return;
    }
    landingAlert.hidden = false;
    landingAlert.textContent = message;
    landingAlert.style.backgroundColor = isError ? 'var(--red-50)' : 'var(--blue-50)';
    landingAlert.style.borderColor = isError ? 'var(--red-200)' : 'var(--blue-200)';
    landingAlert.style.color = isError ? 'var(--red-600)' : 'var(--blue-700)';
  }

  function getValidatedDisplayName() {
    const name = displayNameInput.value.trim();
    if (!name) {
      showLandingNotice('Please enter a display name before entering a room.', true);
      displayNameInput.focus();
      return null;
    }
    sessionStorage.setItem('watchtogether_display_name', name);
    return name;
  }

  // ==================== TOAST NOTIFICATIONS ====================
  let lastAnnouncedText = '';

  function announceForScreenReader(message) {
    if (typeof document.ariaNotify === 'function') {
      document.ariaNotify(message);
      return;
    }
    let textToAnnounce = message;
    if (textToAnnounce === lastAnnouncedText) {
      textToAnnounce += '\u00A0';
    }
    lastAnnouncedText = textToAnnounce;
    srAnnouncer.textContent = textToAnnounce;
  }

  function showToast(message) {
    if (!message || roomView.hidden) return;

    announceForScreenReader(message);

    // Keep stack tidy (max 4 visible toasts)
    while (toastRegion.children.length >= 4) {
      toastRegion.firstElementChild.remove();
    }

    const toast = document.createElement('div');
    toast.className = 'toast-item';

    const label = document.createElement('span');
    label.textContent = message;

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'toast-close';
    closeBtn.setAttribute('aria-label', 'Dismiss notification');
    closeBtn.textContent = '×';

    toast.append(label, closeBtn);
    toastRegion.append(toast);

    let dismissTimer = null;
    const removeToast = () => {
      clearTimeout(dismissTimer);
      if (toast.contains(document.activeElement)) {
        const nextToastBtn =
          toast.nextElementSibling?.querySelector('button') ||
          toast.previousElementSibling?.querySelector('button');
        nextToastBtn?.focus();
      }
      toast.remove();
    };

    const scheduleDismiss = () => {
      clearTimeout(dismissTimer);
      dismissTimer = setTimeout(() => {
        if (toast.contains(document.activeElement)) {
          scheduleDismiss();
          return;
        }
        removeToast();
      }, 3400);
    };

    closeBtn.addEventListener('click', removeToast);
    toast.addEventListener('focusin', () => clearTimeout(dismissTimer));
    toast.addEventListener('focusout', scheduleDismiss);
    scheduleDismiss();
  }

  // ==================== COPY INVITE LINK (MODERN WEB GUIDANCE) ====================
  const copyTimers = new WeakMap();
  let lastCopyFeedback = '';

  function legacyCopy(text) {
    const prevFocus = document.activeElement;
    const field = Object.assign(document.createElement('textarea'), { value: text });
    field.setAttribute('readonly', '');
    field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0';
    document.body.append(field);
    field.select();
    try {
      return document.execCommand('copy');
    } finally {
      field.remove();
      prevFocus?.focus();
    }
  }

  function reportCopyResult(button, ok) {
    clearTimeout(copyTimers.get(button));
    button.removeAttribute('data-copied');
    button.removeAttribute('data-failed');

    let msg = ok ? 'Invite link copied!' : 'Copy failed';
    if (msg === lastCopyFeedback) {
      msg += '\u00A0';
    }
    lastCopyFeedback = msg;

    copyInviteTip.textContent = '';
    void button.offsetWidth;
    button.setAttribute(ok ? 'data-copied' : 'data-failed', '');
    requestAnimationFrame(() => {
      copyInviteTip.textContent = msg;
    });

    copyTimers.set(
      button,
      setTimeout(() => {
        button.removeAttribute('data-copied');
        button.removeAttribute('data-failed');
        copyInviteTip.textContent = '';
      }, 2200)
    );
  }

  async function handleCopyCommand(button, targetEl) {
    const text = targetEl?.textContent?.trim() || window.location.href;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      reportCopyResult(button, true);
    } catch {
      if (legacyCopy(text)) {
        reportCopyResult(button, true);
      } else {
        reportCopyResult(button, false);
      }
    }
  }

  if ('CommandEvent' in window) {
    document.addEventListener(
      'command',
      (event) => {
        if (event.command === '--copy') {
          handleCopyCommand(event.source, event.target);
        }
      },
      true
    );
  } else {
    document.addEventListener('click', (event) => {
      if (event.defaultPrevented) return;
      const button = event.target.closest('button[command="--copy"]');
      if (!button) return;
      const target = document.getElementById(button.getAttribute('commandfor'));
      if (target) {
        handleCopyCommand(button, target);
      }
    });
  }

  // ==================== ROOM ENTRY / EXIT UI ====================
  function enterRoomUI({ roomCode, selfSocketId, role, state, participantsList }) {
    currentRoomCode = roomCode;
    selfId = selfSocketId;
    currentRole = role;
    participants = participantsList || [];
    loadedSourceKey = '';
    unreadChatCount = 0;

    // Update browser URL with shareable ?room=CODE query parameter
    const shareUrl = new URL(window.location.href);
    shareUrl.searchParams.set('room', roomCode);
    window.history.replaceState({}, '', shareUrl);
    inviteUrlSource.textContent = shareUrl.toString();

    activeRoomCodeEl.textContent = roomCode;
    chatMessagesEl.replaceChildren();
    toastRegion.replaceChildren();

    landingView.hidden = true;
    roomView.hidden = false;
    showLandingNotice('');

    renderParticipants();
    updateRoleAndPermissionsUI();
    applyServerPlaybackState(state, { forceSeek: true });
  }

  function resetToLanding(alertMessage = '') {
    stopAllPlayers();
    currentRoomCode = '';
    selfId = '';
    currentRole = 'viewer';
    participants = [];
    loadedSourceKey = '';
    syncedState = {
      videoType: 'none',
      videoUrl: '',
      isPlaying: false,
      timestamp: 0,
      playbackRate: 1,
      receivedAt: Date.now()
    };

    const cleanUrl = new URL(window.location.href);
    cleanUrl.searchParams.delete('room');
    window.history.replaceState({}, '', cleanUrl);

    chatMessagesEl.replaceChildren();
    participantsListEl.replaceChildren();
    toastRegion.replaceChildren();

    roomView.hidden = true;
    landingView.hidden = false;
    showLandingNotice(alertMessage, Boolean(alertMessage));
  }

  // ==================== CREATE / JOIN / LEAVE EVENTS ====================
  createRoomBtn.addEventListener('click', () => {
    const displayName = getValidatedDisplayName();
    if (!displayName) return;

    createRoomBtn.disabled = true;
    socket.emit('createRoom', { displayName }, (res) => {
      createRoomBtn.disabled = false;
      if (!res || !res.ok) {
        showLandingNotice(res?.error || 'Could not create room.');
        return;
      }
      enterRoomUI({
        roomCode: res.roomCode,
        selfSocketId: res.selfId,
        role: res.role,
        state: res.state,
        participantsList: res.participants
      });
    });
  });

  roomCodeInput.addEventListener('input', () => {
    roomCodeInput.value = roomCodeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  });

  joinRoomForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const displayName = getValidatedDisplayName();
    if (!displayName) return;

    const roomCode = roomCodeInput.value.trim().toUpperCase();
    if (roomCode.length !== 6) {
      showLandingNotice('Please enter a valid 6-character room code.', true);
      roomCodeInput.focus();
      return;
    }

    socket.emit('joinRoom', { roomCode, displayName }, (res) => {
      if (!res || !res.ok) {
        showLandingNotice(res?.error || 'Unable to join room.', true);
        return;
      }
      enterRoomUI({
        roomCode: res.roomCode,
        selfSocketId: res.selfId,
        role: res.role,
        state: res.state,
        participantsList: res.participants
      });
    });
  });

  leaveRoomBtn.addEventListener('click', () => {
    socket.emit('leaveRoom');
    resetToLanding('');
  });

  // Collapsible right sidebar
  toggleSidebarBtn.addEventListener('click', () => {
    const collapsed = roomWorkspace.classList.toggle('sidebar-collapsed');
    toggleSidebarBtn.setAttribute('aria-expanded', String(!collapsed));
    toggleSidebarLabel.textContent = collapsed ? 'Show Panel' : 'Hide Panel';
    if (!collapsed && tabChat.getAttribute('aria-selected') === 'true') {
      clearUnreadChat();
    }
  });

  // ==================== ACCESSIBLE TABS ====================
  const sidebarTabs = [tabChat, tabParticipants];

  function activateSidebarTab(selectedTab, moveFocus = false) {
    for (const tab of sidebarTabs) {
      const isSelected = tab === selectedTab;
      tab.setAttribute('aria-selected', String(isSelected));
      tab.toggleAttribute('focusgroupstart', isSelected);
    }

    if (selectedTab === tabChat) {
      panelChat.hidden = false;
      panelParticipants.setAttribute('hidden', 'until-found');
      clearUnreadChat();
    } else {
      panelParticipants.hidden = false;
      panelChat.setAttribute('hidden', 'until-found');
    }

    if (moveFocus) {
      selectedTab.focus();
    }
  }

  function clearUnreadChat() {
    unreadChatCount = 0;
    chatUnreadBadge.hidden = true;
    chatUnreadBadge.textContent = '0';
  }

  tabChat.addEventListener('click', () => activateSidebarTab(tabChat));
  tabParticipants.addEventListener('click', () => activateSidebarTab(tabParticipants));

  // Keyboard arrow navigation fallback for browsers without native focusgroup
  for (const tab of sidebarTabs) {
    tab.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        event.preventDefault();
        const nextTab = tab === tabChat ? tabParticipants : tabChat;
        activateSidebarTab(nextTab, true);
      }
    });
  }

  // Sync tab state if browser find-in-page reveals a hidden="until-found" panel
  panelChat.addEventListener('beforematch', () => activateSidebarTab(tabChat));
  panelParticipants.addEventListener('beforematch', () => activateSidebarTab(tabParticipants));

  // ==================== ROLES & PERMISSIONS UI ====================
  function updateRoleAndPermissionsUI() {
    const allowed = canControl();
    const hasVideo = syncedState.videoType !== 'none';

    myRoleBadge.textContent = getRoleLabel(currentRole);
    myRoleBadge.className = `role-badge role-${currentRole}`;

    // Video loader bar permissions
    videoUrlInput.disabled = !allowed;
    loadVideoBtn.disabled = !allowed;
    sampleMp4Btn.disabled = !allowed;
    videoUrlInput.placeholder = allowed
      ? 'Paste a YouTube link or direct .mp4 / .webm video URL...'
      : 'Ask the host for control to load a video URL';

    // Playback controls permissions
    playPauseBtn.disabled = !allowed || !hasVideo;
    rewindBtn.disabled = !allowed || !hasVideo;
    forwardBtn.disabled = !allowed || !hasVideo;
    seekSlider.disabled = !allowed || !hasVideo;
    speedSelect.disabled = !allowed || !hasVideo;

    viewerLockHint.hidden = allowed;
    viewerShield.hidden = allowed || !hasVideo;
    hostControlsHint.hidden = currentRole !== 'host';

    emptyPlayerHint.textContent = allowed
      ? 'Paste a YouTube URL or a direct .mp4 / .webm link above to start synced playback.'
      : 'Waiting for the Host or a Co-Host to load a video...';
  }

  function renderParticipants() {
    participantsCountBadge.textContent = String(participants.length);

    const rows = participants.map((person) => {
      const li = document.createElement('li');
      li.className = 'participant-row';

      const info = document.createElement('div');
      info.className = 'participant-info';

      const nameLine = document.createElement('div');
      nameLine.className = 'participant-name-line';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'participant-name';
      nameSpan.textContent = person.name;
      nameLine.append(nameSpan);

      if (person.id === selfId) {
        const youTag = document.createElement('span');
        youTag.className = 'you-tag';
        youTag.textContent = '(You)';
        nameLine.append(youTag);
      }

      const badge = document.createElement('span');
      badge.className = `role-badge role-${person.role}`;
      badge.textContent = getRoleLabel(person.role);
      nameLine.append(badge);

      info.append(nameLine);
      li.append(info);

      // Host-only delegation & kick actions for other participants
      if (currentRole === 'host' && person.id !== selfId) {
        const actions = document.createElement('div');
        actions.className = 'participant-actions';

        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        const isCoHost = person.role === 'cohost';
        toggleBtn.className = isCoHost ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm';
        toggleBtn.setAttribute('aria-pressed', String(isCoHost));
        toggleBtn.textContent = isCoHost ? 'Can Control: ON' : 'Can Control';
        toggleBtn.addEventListener('click', () => {
          socket.emit('toggleControl', { targetId: person.id });
        });

        const kickBtn = document.createElement('button');
        kickBtn.type = 'button';
        kickBtn.className = 'btn btn-danger-outline btn-sm';
        kickBtn.setAttribute('aria-label', `Kick ${person.name}`);
        kickBtn.textContent = 'Kick';
        kickBtn.addEventListener('click', () => {
          socket.emit('kickUser', { targetId: person.id });
        });

        actions.append(toggleBtn, kickBtn);
        li.append(actions);
      }

      return li;
    });

    participantsListEl.replaceChildren(...rows);
  }

  // ==================== LIVE TEXT CHAT ====================
  chatForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = chatInput.value.trim();
    if (!text || !currentRoomCode) return;
    socket.emit('chatMessage', { text });
    chatInput.value = '';
  });

  function appendChatMessage(msg) {
    const li = document.createElement('li');

    if (msg.type === 'system') {
      li.className = 'chat-item-system';
      li.textContent = `${msg.text} · ${formatClockTime(msg.createdAt)}`;
      if (msg.showToast) {
        showToast(msg.text);
      }
    } else {
      const isSelf = msg.senderId === selfId;
      li.className = isSelf ? 'chat-item chat-item-self' : 'chat-item';

      const meta = document.createElement('div');
      meta.className = 'chat-meta';

      const authorWrap = document.createElement('span');
      authorWrap.className = 'chat-author-wrap';

      const author = document.createElement('span');
      author.className = 'chat-author';
      author.textContent = isSelf ? `${msg.senderName} (You)` : msg.senderName;
      authorWrap.append(author);

      if (msg.senderRole === 'host' || msg.senderRole === 'cohost') {
        const roleTag = document.createElement('span');
        roleTag.className = 'chat-role-tag';
        roleTag.textContent = getRoleLabel(msg.senderRole);
        authorWrap.append(roleTag);
      }

      const timeEl = document.createElement('time');
      timeEl.className = 'chat-time';
      timeEl.textContent = formatClockTime(msg.createdAt);

      meta.append(authorWrap, timeEl);

      const body = document.createElement('p');
      body.className = 'chat-text';
      body.textContent = msg.text;

      li.append(meta, body);

      // Update unread counter if chat tab is hidden or sidebar collapsed
      const chatVisible =
        tabChat.getAttribute('aria-selected') === 'true' &&
        !roomWorkspace.classList.contains('sidebar-collapsed');
      if (!chatVisible && !isSelf) {
        unreadChatCount += 1;
        chatUnreadBadge.textContent = String(unreadChatCount);
        chatUnreadBadge.hidden = false;
      }
    }

    chatMessagesEl.append(li);
    chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
  }

  // ==================== VIDEO PLAYERS (YOUTUBE + HTML5) ====================
  function stopAllPlayers() {
    autoplayBanner.hidden = true;

    // Stop HTML5 player
    html5Player.pause();
    html5Player.removeAttribute('src');
    html5Player.load();
    html5Player.hidden = true;

    // Stop YouTube player if active
    if (ytPlayer && ytPlayerReady && typeof ytPlayer.stopVideo === 'function') {
      ignoreYtEventsUntil = Date.now() + 800;
      ytPlayer.stopVideo();
    }
    youtubeWrap.hidden = true;
    emptyPlayerState.hidden = false;

    updatePlayButtonVisual(false);
    currentTimeLabel.textContent = '0:00';
    durationLabel.textContent = '0:00';
    seekSlider.value = '0';
  }

  function ensureYouTubePlayer(videoId) {
    if (!ytApiReady) {
      pendingYouTubeVideoId = videoId;
      return;
    }

    pendingYouTubeVideoId = '';

    if (ytPlayer && ytPlayerReady) {
      ignoreYtEventsUntil = Date.now() + 1000;
      const startSeconds = getExpectedTimestamp();
      if (syncedState.isPlaying) {
        ytPlayer.loadVideoById({ videoId, startSeconds });
      } else {
        ytPlayer.cueVideoById({ videoId, startSeconds });
      }
      applyRateAndVolumeToYouTube();
      return;
    }

    if (ytPlayer) {
      // YT.Player is still initializing; onReady will pick up syncedState
      return;
    }

    ytPlayer = new YT.Player('youtube-player', {
      width: '100%',
      height: '100%',
      videoId,
      playerVars: {
        autoplay: syncedState.isPlaying ? 1 : 0,
        controls: 0,
        disablekb: 1,
        rel: 0,
        modestbranding: 1,
        playsinline: 1,
        origin: window.location.origin
      },
      events: {
        onReady: () => {
          ytPlayerReady = true;
          applyRateAndVolumeToYouTube();
          // Request fresh server snapshot on ready so mid-video joiners jump accurately
          socket.emit('requestSync', null, (res) => {
            if (res && res.ok && res.state) {
              applyServerPlaybackState(res.state, { forceSeek: true });
            } else {
              syncActivePlayerToState({ forceSeek: true });
            }
          });
        },
        onStateChange: (event) => {
          if (syncedState.videoType !== 'youtube') return;

          // Natural end of YouTube video
          if (event.data === YT.PlayerState.ENDED) {
            if (canControl() && syncedState.isPlaying) {
              socket.emit('pause', {
                timestamp: getActivePlayerDuration() || getActivePlayerTime(),
                ended: true
              });
            }
            return;
          }

          if (Date.now() < ignoreYtEventsUntil) return;

          // If Host/Co-Host clicked directly inside the YouTube stage to pause/play
          if (canControl()) {
            if (event.data === YT.PlayerState.PAUSED && syncedState.isPlaying) {
              socket.emit('pause', { timestamp: getActivePlayerTime() });
            } else if (event.data === YT.PlayerState.PLAYING && !syncedState.isPlaying) {
              socket.emit('play', { timestamp: getActivePlayerTime() });
            }
          }
        }
      }
    });
  }

  function applyRateAndVolumeToYouTube() {
    if (!ytPlayer || !ytPlayerReady) return;
    if (typeof ytPlayer.setPlaybackRate === 'function') {
      ytPlayer.setPlaybackRate(syncedState.playbackRate);
    }
    if (localMuted) {
      ytPlayer.mute();
    } else {
      ytPlayer.unMute();
      ytPlayer.setVolume(localVolume);
    }
  }

  function applyRateAndVolumeToHtml5() {
    html5Player.playbackRate = syncedState.playbackRate;
    html5Player.muted = localMuted;
    html5Player.volume = Math.max(0, Math.min(1, localVolume / 100));
  }

  /**
   * Applies authoritative playback state from server to the active player.
   */
  function applyServerPlaybackState(nextState, { forceSeek = false } = {}) {
    if (!nextState) return;

    syncedState = {
      videoType: nextState.videoType || 'none',
      videoUrl: nextState.videoUrl || '',
      isPlaying: Boolean(nextState.isPlaying),
      timestamp: Number(nextState.timestamp) || 0,
      playbackRate: Number(nextState.playbackRate) || 1,
      receivedAt: Date.now()
    };

    speedSelect.value = String(syncedState.playbackRate);
    updatePlayButtonVisual(syncedState.isPlaying);
    updateRoleAndPermissionsUI();

    if (syncedState.videoType === 'none' || !syncedState.videoUrl) {
      loadedSourceKey = '';
      stopAllPlayers();
      return;
    }

    const nextSourceKey = `${syncedState.videoType}:${syncedState.videoUrl}`;
    const isNewVideo = nextSourceKey !== loadedSourceKey;
    loadedSourceKey = nextSourceKey;

    emptyPlayerState.hidden = true;

    if (syncedState.videoType === 'youtube') {
      // Switch to YouTube layer
      html5Player.pause();
      html5Player.removeAttribute('src');
      html5Player.hidden = true;
      youtubeWrap.hidden = false;

      const videoId = extractYouTubeId(syncedState.videoUrl);
      if (!videoId) return;

      if (isNewVideo || !ytPlayer || !ytPlayerReady) {
        ensureYouTubePlayer(videoId);
      } else {
        syncActivePlayerToState({ forceSeek });
      }
      return;
    }

    if (syncedState.videoType === 'html5') {
      // Switch to HTML5 <video> layer
      if (ytPlayer && ytPlayerReady && typeof ytPlayer.stopVideo === 'function') {
        ignoreYtEventsUntil = Date.now() + 800;
        ytPlayer.stopVideo();
      }
      youtubeWrap.hidden = true;
      html5Player.hidden = false;

      if (isNewVideo) {
        html5Player.src = syncedState.videoUrl;
        html5Player.load();
        applyRateAndVolumeToHtml5();
      } else {
        syncActivePlayerToState({ forceSeek });
      }
    }
  }

  /**
   * Aligns the currently active video element with syncedState (play/pause, speed, seek).
   */
  function syncActivePlayerToState({ forceSeek = false, isDriftCorrection = false } = {}) {
    const targetTime = getExpectedTimestamp();

    if (syncedState.videoType === 'html5') {
      applyRateAndVolumeToHtml5();

      if (html5Player.readyState >= 1) {
        const duration = Number.isFinite(html5Player.duration) ? html5Player.duration : Infinity;
        const clampedTarget = Math.min(targetTime, duration);
        const drift = Math.abs(html5Player.currentTime - clampedTarget);

        if (forceSeek || drift > DRIFT_THRESHOLD_SECONDS) {
          html5Player.currentTime = clampedTarget;
          if (isDriftCorrection) flashDriftIndicator();
        }
      }

      if (syncedState.isPlaying) {
        if (html5Player.paused && !html5Player.ended) {
          const playPromise = html5Player.play();
          if (playPromise && typeof playPromise.catch === 'function') {
            playPromise.catch(() => {
              autoplayBanner.hidden = false;
            });
          }
        }
      } else if (!html5Player.paused) {
        html5Player.pause();
      }
      return;
    }

    if (syncedState.videoType === 'youtube' && ytPlayer && ytPlayerReady) {
      applyRateAndVolumeToYouTube();

      const duration = getActivePlayerDuration();
      const clampedTarget = duration > 0 ? Math.min(targetTime, duration) : targetTime;
      const actualTime = getActivePlayerTime();
      const drift = Math.abs(actualTime - clampedTarget);

      if (forceSeek || drift > DRIFT_THRESHOLD_SECONDS) {
        ignoreYtEventsUntil = Date.now() + 850;
        ytPlayer.seekTo(clampedTarget, true);
        if (isDriftCorrection) flashDriftIndicator();
      }

      const playerState = ytPlayer.getPlayerState();
      if (syncedState.isPlaying) {
        if (playerState !== YT.PlayerState.PLAYING && playerState !== YT.PlayerState.BUFFERING) {
          ignoreYtEventsUntil = Date.now() + 850;
          ytPlayer.playVideo();
        }
      } else if (playerState === YT.PlayerState.PLAYING || playerState === YT.PlayerState.BUFFERING) {
        ignoreYtEventsUntil = Date.now() + 850;
        ytPlayer.pauseVideo();
      }
    }
  }

  // HTML5 <video> lifecycle hooks
  html5Player.addEventListener('loadedmetadata', () => {
    if (syncedState.videoType !== 'html5') return;
    syncActivePlayerToState({ forceSeek: true });
    updateTimelineUI();
  });

  html5Player.addEventListener('click', () => {
    if (!canControl() || syncedState.videoType !== 'html5') return;
    togglePlayPauseCommand();
  });

  html5Player.addEventListener('ended', () => {
    if (canControl() && syncedState.videoType === 'html5' && syncedState.isPlaying) {
      socket.emit('pause', {
        timestamp: html5Player.duration || html5Player.currentTime,
        ended: true
      });
    }
  });

  autoplayResumeBtn.addEventListener('click', () => {
    autoplayBanner.hidden = true;
    syncActivePlayerToState({ forceSeek: true });
  });

  function getActivePlayerTime() {
    if (syncedState.videoType === 'html5') {
      return Number(html5Player.currentTime) || 0;
    }
    if (
      syncedState.videoType === 'youtube' &&
      ytPlayer &&
      ytPlayerReady &&
      typeof ytPlayer.getCurrentTime === 'function'
    ) {
      return Number(ytPlayer.getCurrentTime()) || 0;
    }
    return 0;
  }

  function getActivePlayerDuration() {
    if (syncedState.videoType === 'html5') {
      return Number.isFinite(html5Player.duration) ? html5Player.duration : 0;
    }
    if (
      syncedState.videoType === 'youtube' &&
      ytPlayer &&
      ytPlayerReady &&
      typeof ytPlayer.getDuration === 'function'
    ) {
      return Number(ytPlayer.getDuration()) || 0;
    }
    return 0;
  }

  function updatePlayButtonVisual(isPlaying) {
    iconPlay.hidden = isPlaying;
    iconPause.hidden = !isPlaying;
    playPauseText.textContent = isPlaying ? 'Pause' : 'Play';
    playPauseBtn.setAttribute('aria-label', isPlaying ? 'Pause video' : 'Play video');
  }

  let resyncBadgeTimer = null;
  function flashDriftIndicator() {
    syncStatusPill.textContent = 'Resyncing...';
    syncStatusPill.classList.add('resyncing');
    clearTimeout(resyncBadgeTimer);
    resyncBadgeTimer = setTimeout(() => {
      syncStatusPill.textContent = 'Synced';
      syncStatusPill.classList.remove('resyncing');
    }, 950);
  }

  // ==================== OUTBOUND SYNCED CONTROLS ====================
  videoLoaderForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!canControl()) return;

    const parsed = parseVideoInput(videoUrlInput.value);
    if (!parsed) {
      showToast('Please enter a valid YouTube link or direct http(s) video URL.');
      videoUrlInput.focus();
      return;
    }

    socket.emit(
      'loadVideo',
      { videoType: parsed.videoType, videoUrl: parsed.videoUrl },
      (res) => {
        if (res && res.ok) {
          videoUrlInput.value = '';
        } else if (res?.error) {
          showToast(res.error);
        }
      }
    );
  });

  sampleMp4Btn.addEventListener('click', () => {
    if (!canControl()) return;
    socket.emit('loadVideo', {
      videoType: 'html5',
      videoUrl: SAMPLE_MP4_URL
    });
  });

  function togglePlayPauseCommand() {
    if (!canControl() || syncedState.videoType === 'none') return;
    const currentPos = getActivePlayerTime();
    if (syncedState.isPlaying) {
      socket.emit('pause', { timestamp: currentPos });
    } else {
      socket.emit('play', { timestamp: currentPos });
    }
  }

  playPauseBtn.addEventListener('click', togglePlayPauseCommand);

  rewindBtn.addEventListener('click', () => {
    if (!canControl() || syncedState.videoType === 'none') return;
    const nextPos = Math.max(0, getActivePlayerTime() - 10);
    socket.emit('seek', { timestamp: nextPos });
  });

  forwardBtn.addEventListener('click', () => {
    if (!canControl() || syncedState.videoType === 'none') return;
    const duration = getActivePlayerDuration();
    const rawNext = getActivePlayerTime() + 10;
    const nextPos = duration > 0 ? Math.min(duration, rawNext) : rawNext;
    socket.emit('seek', { timestamp: nextPos });
  });

  seekSlider.addEventListener('input', () => {
    if (!canControl() || syncedState.videoType === 'none') return;
    isUserSeeking = true;
    const duration = getActivePlayerDuration();
    if (duration > 0) {
      const previewSeconds = (Number(seekSlider.value) / 100) * duration;
      currentTimeLabel.textContent = formatTime(previewSeconds);
    }
  });

  seekSlider.addEventListener('change', () => {
    if (!canControl() || syncedState.videoType === 'none') {
      isUserSeeking = false;
      return;
    }
    const duration = getActivePlayerDuration();
    isUserSeeking = false;
    if (duration > 0) {
      const targetSeconds = (Number(seekSlider.value) / 100) * duration;
      socket.emit('seek', { timestamp: targetSeconds });
    }
  });

  speedSelect.addEventListener('change', () => {
    if (!canControl() || syncedState.videoType === 'none') return;
    const nextRate = Number(speedSelect.value);
    socket.emit('speed', {
      playbackRate: nextRate,
      timestamp: getActivePlayerTime()
    });
  });

  // ==================== LOCAL AUDIO & FULLSCREEN CONTROLS ====================
  function applyLocalAudioSettings() {
    iconUnmuted.hidden = localMuted || localVolume === 0;
    iconMuted.hidden = !(localMuted || localVolume === 0);
    muteBtn.setAttribute('aria-label', localMuted ? 'Unmute local audio' : 'Mute local audio');

    if (syncedState.videoType === 'html5') {
      applyRateAndVolumeToHtml5();
    } else if (syncedState.videoType === 'youtube') {
      applyRateAndVolumeToYouTube();
    }
  }

  muteBtn.addEventListener('click', () => {
    localMuted = !localMuted;
    applyLocalAudioSettings();
  });

  volumeSlider.addEventListener('input', () => {
    localVolume = Number(volumeSlider.value);
    if (localVolume > 0 && localMuted) {
      localMuted = false;
    }
    applyLocalAudioSettings();
  });

  fullscreenBtn.addEventListener('click', () => {
    if (!document.fullscreenElement) {
      videoStage.requestFullscreen?.();
    } else {
      document.exitFullscreen?.();
    }
  });

  // ==================== TIMELINE UI & >2s DRIFT CORRECTION LOOP ====================
  function updateTimelineUI() {
    if (syncedState.videoType === 'none') return;
    const duration = getActivePlayerDuration();
    const current = getActivePlayerTime();

    if (!isUserSeeking) {
      currentTimeLabel.textContent = formatTime(current);
      if (duration > 0) {
        seekSlider.value = String(Math.min(100, (current / duration) * 100));
      } else {
        seekSlider.value = '0';
      }
    }
    durationLabel.textContent = duration > 0 ? formatTime(duration) : '0:00';
  }

  // Smooth UI progress bar updates every 400ms
  setInterval(updateTimelineUI, 400);

  // Local drift check every 1.5s (> 2 seconds behind/ahead quietly seeks back into sync)
  setInterval(() => {
    if (!currentRoomCode || syncedState.videoType === 'none' || isUserSeeking) return;
    syncActivePlayerToState({ forceSeek: false, isDriftCorrection: true });
  }, 1500);

  // Resync immediately when returning to a backgrounded tab
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && currentRoomCode) {
      socket.emit('requestSync', null, (res) => {
        if (res && res.ok && res.state) {
          applyServerPlaybackState(res.state, { forceSeek: false });
        }
      });
    }
  });

  // ==================== INBOUND SOCKET EVENTS ====================
  socket.on('stateUpdate', ({ state } = {}) => {
    if (!state) return;
    applyServerPlaybackState(state, { forceSeek: true });
  });

  socket.on('driftSync', (state) => {
    if (!state || isUserSeeking) return;
    syncedState = {
      videoType: state.videoType || 'none',
      videoUrl: state.videoUrl || '',
      isPlaying: Boolean(state.isPlaying),
      timestamp: Number(state.timestamp) || 0,
      playbackRate: Number(state.playbackRate) || 1,
      receivedAt: Date.now()
    };
    syncActivePlayerToState({ forceSeek: false, isDriftCorrection: true });
  });

  socket.on('participantsUpdate', (list) => {
    participants = Array.isArray(list) ? list : [];
    const me = participants.find((p) => p.id === selfId);
    if (me && me.role !== currentRole) {
      currentRole = me.role;
      updateRoleAndPermissionsUI();
    }
    renderParticipants();
  });

  socket.on('roleUpdated', ({ role } = {}) => {
    if (!role) return;
    currentRole = role;
    updateRoleAndPermissionsUI();
    renderParticipants();
  });

  socket.on('chatMessage', (msg) => {
    if (!msg) return;
    appendChatMessage(msg);
  });

  socket.on('kicked', ({ message } = {}) => {
    resetToLanding(message || 'You were removed from the room by the Host.');
  });
})();
