/* global io, YT */

(() => {
  const SAMPLE_MP4_URL = 'https://media.w3.org/2010/05/sintel/trailer.mp4';
  const DRIFT_THRESHOLD_SECONDS = 2.0;
  const DEFAULT_ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];
  const SPEAKING_THRESHOLD = 16;

  // Same-origin Socket.io connection (works over HTTP locally and HTTPS/WSS on Render)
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
  const copyInviteTip = document.getElementById('copy-invite-tip');
  const toggleSidebarBtn = document.getElementById('toggle-sidebar-btn');
  const toggleSidebarLabel = document.getElementById('toggle-sidebar-label');
  const leaveRoomBtn = document.getElementById('leave-room-btn');
  const roomWorkspace = document.getElementById('room-workspace');

  // Phase 2: Stage mode bar & screen share elements
  const modeVideoBtn = document.getElementById('mode-video-btn');
  const modeScreenBtn = document.getElementById('mode-screen-btn');
  const modeScreenBtnText = document.getElementById('mode-screen-btn-text');
  const screenshareUnsupportedNote = document.getElementById('screenshare-unsupported-note');
  const screenshareTipToggleBtn = document.getElementById('screenshare-tip-toggle-btn');
  const screenshareTipBanner = document.getElementById('screenshare-tip-banner');
  const dismissScreenshareTipBtn = document.getElementById('dismiss-screenshare-tip-btn');
  const stopScreenshareToolbarBtn = document.getElementById('stop-screenshare-toolbar-btn');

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

  const screenStageLayer = document.getElementById('screen-stage-layer');
  const screenSharerBadge = document.getElementById('screen-sharer-badge');
  const screenRemotePlayer = document.getElementById('screen-remote-player');
  const screenLocalSharerPanel = document.getElementById('screen-local-sharer-panel');
  const screenLocalPreview = document.getElementById('screen-local-preview');
  const toggleLocalPreviewBtn = document.getElementById('toggle-local-preview-btn');
  const stopScreenshareStageBtn = document.getElementById('stop-screenshare-stage-btn');

  const timelineRow = document.getElementById('timeline-row');
  const syncedControlsGroup = document.getElementById('synced-controls-group');
  const screenViewerNote = document.getElementById('screen-viewer-note');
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

  // Phase 2: Voice bar & modal dialog elements
  const voiceCountPill = document.getElementById('voice-count-pill');
  const selfHostMutedBadge = document.getElementById('self-host-muted-badge');
  const voiceMuteBtn = document.getElementById('voice-mute-btn');
  const voiceJoinLeaveBtn = document.getElementById('voice-join-leave-btn');
  const meshBandwidthNote = document.getElementById('mesh-bandwidth-note');
  const remoteAudioContainer = document.getElementById('remote-audio-container');
  const openInfoDialogBtn = document.getElementById('open-info-dialog-btn');
  const roomInfoDialog = document.getElementById('room-info-dialog');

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

  // Phase 1 synced video state
  let syncedState = {
    videoType: 'none',
    videoUrl: '',
    isPlaying: false,
    timestamp: 0,
    playbackRate: 1,
    receivedAt: Date.now()
  };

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

  // ==================== PHASE 2: WEBRTC & MEDIA STATE ====================
  const supportsDisplayMedia = Boolean(
    navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function'
  );

  // Two strictly separated RTCPeerConnection Maps so voice and screen never interfere
  const voicePeers = new Map(); // peerId -> { pc, audioEl, analyser, dataArray, sourceNode }
  const screenPeers = new Map(); // peerId -> RTCPeerConnection
  const pendingIceCandidates = new Map(); // "${channel}:${peerId}" -> RTCIceCandidateInit[]

  let cachedIceServers = null;

  // Room-wide Phase 2 snapshot from server
  let mediaState = {
    voiceUsers: [], // [{ id, muted, hostMuted }]
    screenSharerId: null,
    screenSharerName: ''
  };

  // Local voice chat state
  let inVoice = false;
  let voiceMuted = false;
  let hostMuted = false;
  let localVoiceStream = null;
  let audioContext = null;
  let localVoiceAnalyser = null;
  let localVoiceDataArray = null;
  let localVoiceSourceNode = null;
  const speakingPeerIds = new Set();

  // Local desktop screen share state
  let localScreenStream = null;
  let showingLocalPreview = false;

  // ==================== INITIALIZATION & PROGRESSIVE ENHANCEMENT ====================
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

  if (!supportsDisplayMedia) {
    modeScreenBtn.disabled = true;
    modeScreenBtn.title = 'Screen sharing requires a desktop browser';
    screenshareUnsupportedNote.hidden = false;
  }

  // Native <dialog> fallback for browsers without Invoker Commands or closedby="any"
  if (!('commandForElement' in HTMLButtonElement.prototype) && openInfoDialogBtn && roomInfoDialog) {
    openInfoDialogBtn.addEventListener('click', () => {
      roomInfoDialog.showModal();
    });
  }

  if (!('closedBy' in HTMLDialogElement.prototype) && roomInfoDialog) {
    const isOutsideDialog = (e, dialog) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    roomInfoDialog.addEventListener('pointerdown', (e) => {
      pressedOutside = isOutsideDialog(e, roomInfoDialog);
    });
    roomInfoDialog.addEventListener('pointerup', (e) => {
      if (pressedOutside && isOutsideDialog(e, roomInfoDialog)) {
        roomInfoDialog.close();
      }
    });
  }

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

  function isScreenShareActive() {
    return Boolean(mediaState.screenSharerId);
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

  function getVoiceRecord(userId) {
    return mediaState.voiceUsers.find((v) => v.id === userId) || null;
  }

  function getExpectedTimestamp() {
    if (syncedState.videoType === 'none') return 0;
    if (!syncedState.isPlaying) return syncedState.timestamp;
    const elapsedSeconds = Math.max(0, (Date.now() - syncedState.receivedAt) / 1000);
    return syncedState.timestamp + elapsedSeconds * syncedState.playbackRate;
  }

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

  // ==================== ICE SERVERS FETCH ====================
  async function getIceServers() {
    if (cachedIceServers) return cachedIceServers;
    try {
      const res = await fetch('/api/ice-servers');
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
          cachedIceServers = data.iceServers;
          return cachedIceServers;
        }
      }
    } catch {
      // Fall back to default public STUN server
    }
    cachedIceServers = DEFAULT_ICE_SERVERS;
    return cachedIceServers;
  }

  async function queueOrAddIceCandidate(channel, peerId, pc, candidate) {
    const key = `${channel}:${peerId}`;
    if (pc && pc.remoteDescription && pc.remoteDescription.type) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch {
        // Ignore stale candidate after connection teardown
      }
    } else {
      const list = pendingIceCandidates.get(key) || [];
      list.push(candidate);
      pendingIceCandidates.set(key, list);
    }
  }

  async function flushQueuedIceCandidates(channel, peerId, pc) {
    const key = `${channel}:${peerId}`;
    const queued = pendingIceCandidates.get(key);
    if (!queued || queued.length === 0) return;
    pendingIceCandidates.delete(key);

    for (const candidate of queued) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch {
        // Ignore invalid/stale candidate
      }
    }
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

  // ==================== COPY INVITE LINK ====================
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
  function enterRoomUI({
    roomCode,
    selfSocketId,
    role,
    state,
    participantsList,
    initialMediaState
  }) {
    currentRoomCode = roomCode;
    selfId = selfSocketId;
    currentRole = role;
    participants = participantsList || [];
    loadedSourceKey = '';
    unreadChatCount = 0;

    mediaState = initialMediaState || {
      voiceUsers: [],
      screenSharerId: null,
      screenSharerName: ''
    };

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

    // Reset sidebar to active Chat tab on room entry
    activateSidebarTab(tabChat);

    // Warm ICE server cache asynchronously
    getIceServers();

    renderParticipants();
    updateVoiceAndStageModeUI();
    updateRoleAndPermissionsUI();
    applyServerPlaybackState(state, { forceSeek: true });
  }

  function resetToLanding(alertMessage = '') {
    cleanupLocalVoice(false);
    stopLocalScreenShare(false);
    closeAllScreenPeers();
    stopAllPlayers();

    currentRoomCode = '';
    selfId = '';
    currentRole = 'viewer';
    participants = [];
    loadedSourceKey = '';
    pendingIceCandidates.clear();

    mediaState = {
      voiceUsers: [],
      screenSharerId: null,
      screenSharerName: ''
    };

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
    screenshareTipBanner.hidden = true;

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
        participantsList: res.participants,
        initialMediaState: res.mediaState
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
        participantsList: res.participants,
        initialMediaState: res.mediaState
      });
    });
  });

  leaveRoomBtn.addEventListener('click', () => {
    cleanupLocalVoice(true);
    stopLocalScreenShare(true);
    socket.emit('leaveRoom');
    resetToLanding('');
  });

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
      panelChat.removeAttribute('hidden');
      panelParticipants.setAttribute('hidden', 'until-found');
      clearUnreadChat();
      requestAnimationFrame(() => {
        chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
      });
    } else {
      panelParticipants.removeAttribute('hidden');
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

  for (const tab of sidebarTabs) {
    tab.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        event.preventDefault();
        const nextTab = tab === tabChat ? tabParticipants : tabChat;
        activateSidebarTab(nextTab, true);
      }
    });
  }

  panelChat.addEventListener('beforematch', () => activateSidebarTab(tabChat));
  panelParticipants.addEventListener('beforematch', () => activateSidebarTab(tabParticipants));

  // ==================== ROLES, STAGE MODE & PARTICIPANTS UI ====================
  function updateRoleAndPermissionsUI() {
    const allowed = canControl();
    const hasVideo = syncedState.videoType !== 'none';
    const screenActive = isScreenShareActive();

    myRoleBadge.textContent = getRoleLabel(currentRole);
    myRoleBadge.className = `role-badge role-${currentRole}`;

    // Mode toggle permissions
    modeVideoBtn.disabled = !allowed && screenActive;
    if (!supportsDisplayMedia) {
      modeScreenBtn.disabled = true;
      modeScreenBtn.title = 'Screen sharing requires a desktop browser';
    } else {
      const otherIsSharing = screenActive && mediaState.screenSharerId !== selfId;
      modeScreenBtn.disabled = !allowed || otherIsSharing;
      modeScreenBtn.title = !allowed
        ? 'Ask the host for Co-Host control to share your screen'
        : otherIsSharing
          ? `${mediaState.screenSharerName} is currently sharing their screen`
          : '';
    }

    screenshareTipToggleBtn.hidden = !allowed;

    // Video loader bar permissions & visibility
    videoLoaderForm.hidden = screenActive;
    videoUrlInput.disabled = !allowed;
    loadVideoBtn.disabled = !allowed;
    sampleMp4Btn.disabled = !allowed;
    videoUrlInput.placeholder = allowed
      ? 'Paste a YouTube link or direct .mp4 / .webm video URL...'
      : 'Ask the host for control to load a video URL';

    // Playback controls bar switching between Shared Video and Live Screen Share
    timelineRow.hidden = screenActive;
    syncedControlsGroup.hidden = screenActive;
    screenViewerNote.hidden = !screenActive;

    playPauseBtn.disabled = !allowed || !hasVideo;
    rewindBtn.disabled = !allowed || !hasVideo;
    forwardBtn.disabled = !allowed || !hasVideo;
    seekSlider.disabled = !allowed || !hasVideo;
    speedSelect.disabled = !allowed || !hasVideo;

    viewerLockHint.hidden = allowed;
    viewerShield.hidden = allowed || !hasVideo || screenActive;
    hostControlsHint.hidden = currentRole !== 'host';

    emptyPlayerHint.textContent = allowed
      ? 'Paste a YouTube URL or a direct .mp4 / .webm link above, or click Share Screen on desktop.'
      : 'Waiting for the Host or a Co-Host to load a video or share their screen...';
  }

  function updateVoiceAndStageModeUI() {
    // 1. Voice Bar UI
    const activeVoiceCount = mediaState.voiceUsers.length;
    voiceCountPill.textContent = `${activeVoiceCount} active`;
    voiceCountPill.classList.toggle('has-active', activeVoiceCount > 0);

    voiceJoinLeaveBtn.textContent = inVoice ? 'Leave Voice' : 'Join Voice';
    voiceJoinLeaveBtn.className = inVoice
      ? 'btn btn-danger-outline btn-sm'
      : 'btn btn-primary btn-sm';

    voiceMuteBtn.hidden = !inVoice;
    voiceMuteBtn.disabled = hostMuted;
    voiceMuteBtn.textContent = hostMuted
      ? 'Muted'
      : voiceMuted
        ? 'Unmute Mic'
        : 'Mute Mic';
    selfHostMutedBadge.hidden = !(inVoice && hostMuted);

    // 2. >6 Users Mesh Bandwidth Note
    const screenMeshCount = mediaState.screenSharerId ? participants.length : 0;
    const peakMeshUsers = Math.max(activeVoiceCount, screenMeshCount);
    meshBandwidthNote.hidden = peakMeshUsers <= 6;

    // 3. Stage Mode & Screen Share Stage Layer
    const screenActive = isScreenShareActive();
    const amSharing = screenActive && mediaState.screenSharerId === selfId;

    modeVideoBtn.classList.toggle('is-active', !screenActive);
    modeVideoBtn.setAttribute('aria-pressed', String(!screenActive));

    modeScreenBtn.classList.toggle('is-active', screenActive);
    modeScreenBtn.setAttribute('aria-pressed', String(screenActive));
    modeScreenBtnText.textContent = amSharing ? 'Sharing Screen' : 'Share Screen';

    stopScreenshareToolbarBtn.hidden = !(
      amSharing ||
      (screenActive && currentRole === 'host')
    );

    if (screenActive) {
      pauseSharedVideoForScreenShare();
      screenStageLayer.hidden = false;
      const sharerLabel = amSharing
        ? 'You are sharing your screen'
        : `${mediaState.screenSharerName || 'Host'} is sharing their screen`;
      screenSharerBadge.textContent = sharerLabel;

      screenLocalSharerPanel.hidden = !amSharing;
      screenRemotePlayer.hidden = amSharing;

      if (!amSharing) {
        screenViewerNote.textContent = `Live screen share — ${mediaState.screenSharerName || 'the sharer'} controls playback directly on their own screen.`;
      } else {
        screenViewerNote.textContent = 'You are broadcasting your screen to the room.';
      }

      syncStatusPill.textContent = 'Live Screen';
      syncStatusPill.classList.add('live-screen');
      syncStatusPill.classList.remove('resyncing');
    } else {
      screenStageLayer.hidden = true;
      screenLocalSharerPanel.hidden = true;
      screenRemotePlayer.hidden = true;
      syncStatusPill.textContent = 'Synced';
      syncStatusPill.classList.remove('live-screen');
    }

    updateRoleAndPermissionsUI();
  }

  function formatMicBadgeState(userId, voiceInfo) {
    if (!voiceInfo) return null;
    if (voiceInfo.hostMuted) {
      return { text: 'Muted by host', className: 'mic-badge mic-badge-host-muted' };
    }
    if (voiceInfo.muted) {
      return { text: 'Muted', className: 'mic-badge mic-badge-muted' };
    }
    if (speakingPeerIds.has(userId)) {
      return { text: 'Speaking', className: 'mic-badge mic-badge-speaking' };
    }
    return { text: 'In Voice', className: 'mic-badge mic-badge-active' };
  }

  function renderParticipants() {
    participantsCountBadge.textContent = String(participants.length);

    const rows = participants.map((person) => {
      const voiceInfo = getVoiceRecord(person.id);
      const isSharer = mediaState.screenSharerId === person.id;
      const isSpeaking =
        Boolean(voiceInfo) &&
        !voiceInfo.muted &&
        !voiceInfo.hostMuted &&
        speakingPeerIds.has(person.id);

      const li = document.createElement('li');
      li.className = isSpeaking ? 'participant-row is-speaking' : 'participant-row';
      li.dataset.participantId = person.id;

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

      const roleBadge = document.createElement('span');
      roleBadge.className = `role-badge role-${person.role}`;
      roleBadge.textContent = getRoleLabel(person.role);
      nameLine.append(roleBadge);

      info.append(nameLine);

      // Secondary status line for Sharing + Voice Mic badges
      const statusLine = document.createElement('div');
      statusLine.className = 'participant-status-line';

      if (isSharer) {
        const shareBadge = document.createElement('span');
        shareBadge.className = 'status-badge-sharing';
        shareBadge.textContent = 'Sharing';
        statusLine.append(shareBadge);
      }

      const micBadgeData = formatMicBadgeState(person.id, voiceInfo);
      const micBadge = document.createElement('span');
      micBadge.dataset.micBadgeFor = person.id;
      if (micBadgeData) {
        micBadge.className = micBadgeData.className;
        micBadge.textContent = micBadgeData.text;
      } else {
        micBadge.hidden = true;
      }
      statusLine.append(micBadge);

      if (isSharer || micBadgeData) {
        info.append(statusLine);
      }

      li.append(info);

      // Host-only moderation actions for other participants
      if (currentRole === 'host' && person.id !== selfId) {
        const actions = document.createElement('div');
        actions.className = 'participant-actions';

        if (voiceInfo) {
          const hostMuteBtn = document.createElement('button');
          hostMuteBtn.type = 'button';
          hostMuteBtn.className = voiceInfo.hostMuted
            ? 'btn btn-primary btn-xs'
            : 'btn btn-secondary btn-xs';
          hostMuteBtn.setAttribute('aria-pressed', String(voiceInfo.hostMuted));
          hostMuteBtn.textContent = voiceInfo.hostMuted ? 'Unmute Allow' : 'Mute';
          hostMuteBtn.addEventListener('click', () => {
            socket.emit('host-mute-user', { targetId: person.id });
          });
          actions.append(hostMuteBtn);
        }

        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        const isCoHost = person.role === 'cohost';
        toggleBtn.className = isCoHost ? 'btn btn-primary btn-xs' : 'btn btn-secondary btn-xs';
        toggleBtn.setAttribute('aria-pressed', String(isCoHost));
        toggleBtn.textContent = isCoHost ? 'Can Control: ON' : 'Can Control';
        toggleBtn.addEventListener('click', () => {
          socket.emit('toggleControl', { targetId: person.id });
        });

        const kickBtn = document.createElement('button');
        kickBtn.type = 'button';
        kickBtn.className = 'btn btn-danger-outline btn-xs';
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

  /**
   * Updates speaking classes and mic badges in-place so Host action buttons never drop clicks.
   */
  function updateSpeakingDOMInPlace() {
    for (const person of participants) {
      const row = participantsListEl.querySelector(`[data-participant-id="${CSS.escape(person.id)}"]`);
      if (!row) continue;

      const voiceInfo = getVoiceRecord(person.id);
      const isSpeaking =
        Boolean(voiceInfo) &&
        !voiceInfo.muted &&
        !voiceInfo.hostMuted &&
        speakingPeerIds.has(person.id);

      row.classList.toggle('is-speaking', isSpeaking);

      const micBadge = row.querySelector(`[data-mic-badge-for="${CSS.escape(person.id)}"]`);
      if (micBadge && voiceInfo) {
        const badgeData = formatMicBadgeState(person.id, voiceInfo);
        if (badgeData) {
          micBadge.hidden = false;
          micBadge.className = badgeData.className;
          micBadge.textContent = badgeData.text;
        }
      }
    }
  }

  // ==================== PHASE 2: VOICE CHAT WEBRTC (`voicePeers`) ====================
  function ensureAudioContext() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!audioContext) {
      audioContext = new AudioCtx();
    }
    if (audioContext.state === 'suspended') {
      audioContext.resume().catch(() => {});
    }
    return audioContext;
  }

  function createStreamAnalyser(stream) {
    const ctx = ensureAudioContext();
    if (!ctx || !stream || stream.getAudioTracks().length === 0) return null;
    try {
      const sourceNode = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.65;
      sourceNode.connect(analyser);
      const dataArray = new Uint8Array(analyser.frequencyBinCount);
      return { sourceNode, analyser, dataArray };
    } catch {
      return null;
    }
  }

  function isAnalyserSpeaking(analyser, dataArray) {
    if (!analyser || !dataArray) return false;
    analyser.getByteFrequencyData(dataArray);
    let sum = 0;
    const bins = Math.min(36, dataArray.length);
    for (let i = 1; i < bins; i += 1) {
      sum += dataArray[i];
    }
    const average = sum / Math.max(1, bins - 1);
    return average > SPEAKING_THRESHOLD;
  }

  // Sample Web Audio Analysers every 180ms for active-speaker highlighting
  setInterval(() => {
    if (!currentRoomCode || mediaState.voiceUsers.length === 0) {
      if (speakingPeerIds.size > 0) {
        speakingPeerIds.clear();
        updateSpeakingDOMInPlace();
      }
      return;
    }

    let changed = false;

    // 1. Check local microphone
    const selfWasSpeaking = speakingPeerIds.has(selfId);
    const selfNowSpeaking =
      inVoice &&
      !voiceMuted &&
      !hostMuted &&
      isAnalyserSpeaking(localVoiceAnalyser, localVoiceDataArray);

    if (selfNowSpeaking !== selfWasSpeaking) {
      changed = true;
      if (selfNowSpeaking) speakingPeerIds.add(selfId);
      else speakingPeerIds.delete(selfId);
    }

    // 2. Check each remote voice peer
    for (const [peerId, entry] of voicePeers.entries()) {
      const peerVoiceInfo = getVoiceRecord(peerId);
      const wasSpeaking = speakingPeerIds.has(peerId);
      const nowSpeaking =
        Boolean(peerVoiceInfo) &&
        !peerVoiceInfo.muted &&
        !peerVoiceInfo.hostMuted &&
        isAnalyserSpeaking(entry.analyser, entry.dataArray);

      if (nowSpeaking !== wasSpeaking) {
        changed = true;
        if (nowSpeaking) speakingPeerIds.add(peerId);
        else speakingPeerIds.delete(peerId);
      }
    }

    if (changed) {
      updateSpeakingDOMInPlace();
    }
  }, 180);

  async function createVoicePeerConnection(peerId, initiator) {
    closeVoicePeer(peerId);

    const iceServers = await getIceServers();
    const pc = new RTCPeerConnection({ iceServers });

    const peerEntry = {
      pc,
      audioEl: null,
      analyser: null,
      dataArray: null,
      sourceNode: null
    };
    voicePeers.set(peerId, peerEntry);

    if (localVoiceStream) {
      for (const track of localVoiceStream.getAudioTracks()) {
        pc.addTrack(track, localVoiceStream);
      }
    }

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        socket.emit('webrtc-ice-candidate', {
          targetId: peerId,
          channel: 'voice',
          candidate: event.candidate
        });
      }
    };

    pc.ontrack = (event) => {
      const [remoteStream] = event.streams;
      if (!remoteStream) return;

      let audioEl = peerEntry.audioEl;
      if (!audioEl) {
        audioEl = document.createElement('audio');
        audioEl.autoplay = true;
        audioEl.playsInline = true;
        audioEl.dataset.voicePeer = peerId;
        remoteAudioContainer.append(audioEl);
        peerEntry.audioEl = audioEl;
      }

      audioEl.srcObject = remoteStream;
      audioEl.play().catch(() => {});

      // Attach Web Audio API AnalyserNode for remote speaker highlighting
      if (!peerEntry.analyser) {
        const nodes = createStreamAnalyser(remoteStream);
        if (nodes) {
          peerEntry.sourceNode = nodes.sourceNode;
          peerEntry.analyser = nodes.analyser;
          peerEntry.dataArray = nodes.dataArray;
        }
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        closeVoicePeer(peerId);
      }
    };

    if (initiator) {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      socket.emit('webrtc-offer', {
        targetId: peerId,
        channel: 'voice',
        sdp: pc.localDescription
      });
    }

    return peerEntry;
  }

  function closeVoicePeer(peerId) {
    const entry = voicePeers.get(peerId);
    pendingIceCandidates.delete(`voice:${peerId}`);
    speakingPeerIds.delete(peerId);
    if (!entry) return;

    voicePeers.delete(peerId);

    try {
      entry.sourceNode?.disconnect();
      entry.analyser?.disconnect();
    } catch {
      // Ignore Web Audio disconnect errors
    }

    if (entry.audioEl) {
      entry.audioEl.pause();
      entry.audioEl.srcObject = null;
      entry.audioEl.remove();
    }

    try {
      entry.pc.onicecandidate = null;
      entry.pc.ontrack = null;
      entry.pc.onconnectionstatechange = null;
      entry.pc.close();
    } catch {
      // Ignore already closed RTCPeerConnection
    }
  }

  function cleanupLocalVoice(notifyServer = false) {
    for (const peerId of Array.from(voicePeers.keys())) {
      closeVoicePeer(peerId);
    }
    remoteAudioContainer.replaceChildren();

    if (localVoiceSourceNode || localVoiceAnalyser) {
      try {
        localVoiceSourceNode?.disconnect();
        localVoiceAnalyser?.disconnect();
      } catch {
        // Ignore
      }
      localVoiceSourceNode = null;
      localVoiceAnalyser = null;
      localVoiceDataArray = null;
    }

    if (localVoiceStream) {
      for (const track of localVoiceStream.getTracks()) {
        track.stop();
      }
      localVoiceStream = null;
    }

    const wasInVoice = inVoice;
    inVoice = false;
    voiceMuted = false;
    hostMuted = false;
    speakingPeerIds.delete(selfId);

    if (notifyServer && wasInVoice && currentRoomCode) {
      socket.emit('voice-leave');
    }

    updateVoiceAndStageModeUI();
    renderParticipants();
  }

  async function joinVoiceChat() {
    if (inVoice || !currentRoomCode) return;

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      showToast('Voice chat requires HTTPS or localhost with microphone support.');
      return;
    }

    voiceJoinLeaveBtn.disabled = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: false
      });

      localVoiceStream = stream;
      inVoice = true;
      voiceMuted = false;
      hostMuted = false;

      const localNodes = createStreamAnalyser(stream);
      if (localNodes) {
        localVoiceSourceNode = localNodes.sourceNode;
        localVoiceAnalyser = localNodes.analyser;
        localVoiceDataArray = localNodes.dataArray;
      }

      socket.emit('voice-join', { muted: false }, async (res) => {
        voiceJoinLeaveBtn.disabled = false;
        if (!res || !res.ok) {
          cleanupLocalVoice(false);
          showToast(res?.error || 'Could not join voice chat.');
          return;
        }

        if (res.hostMuted) {
          hostMuted = true;
          voiceMuted = true;
          for (const track of stream.getAudioTracks()) {
            track.enabled = false;
          }
        }

        if (res.mediaState) {
          mediaState = res.mediaState;
        }

        updateVoiceAndStageModeUI();
        renderParticipants();

        const peers = Array.isArray(res.peers) ? res.peers : [];
        for (const peerId of peers) {
          try {
            await createVoicePeerConnection(peerId, true);
          } catch {
            // Continue connecting to remaining peers
          }
        }
      });
    } catch (err) {
      voiceJoinLeaveBtn.disabled = false;
      const denied = err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError');
      showToast(
        denied
          ? 'Microphone permission was denied. Allow mic access in your browser settings to join voice.'
          : 'Could not access a microphone on this device.'
      );
    }
  }

  voiceJoinLeaveBtn.addEventListener('click', () => {
    if (inVoice) {
      cleanupLocalVoice(true);
    } else {
      joinVoiceChat();
    }
  });

  voiceMuteBtn.addEventListener('click', () => {
    if (!inVoice || !localVoiceStream) return;
    if (hostMuted) {
      showToast('You are currently muted by the Host.');
      return;
    }

    voiceMuted = !voiceMuted;
    for (const track of localVoiceStream.getAudioTracks()) {
      track.enabled = !voiceMuted;
    }

    if (voiceMuted) {
      speakingPeerIds.delete(selfId);
    }

    updateVoiceAndStageModeUI();
    socket.emit('voice-toggle-mute', { muted: voiceMuted });
  });

  // ==================== PHASE 2: DESKTOP SCREEN SHARE (`screenPeers`) ====================
  screenshareTipToggleBtn.addEventListener('click', () => {
    screenshareTipBanner.hidden = !screenshareTipBanner.hidden;
  });

  dismissScreenshareTipBtn.addEventListener('click', () => {
    screenshareTipBanner.hidden = true;
  });

  toggleLocalPreviewBtn.addEventListener('click', () => {
    showingLocalPreview = !showingLocalPreview;
    screenLocalPreview.hidden = !showingLocalPreview;
    toggleLocalPreviewBtn.textContent = showingLocalPreview
      ? 'Hide Muted Preview'
      : 'Show Muted Preview';
  });

  function closeScreenPeer(peerId) {
    const pc = screenPeers.get(peerId);
    pendingIceCandidates.delete(`screen:${peerId}`);
    if (!pc) return;
    screenPeers.delete(peerId);

    try {
      pc.onicecandidate = null;
      pc.ontrack = null;
      pc.onconnectionstatechange = null;
      pc.close();
    } catch {
      // Ignore already closed RTCPeerConnection
    }
  }

  function closeAllScreenPeers() {
    for (const peerId of Array.from(screenPeers.keys())) {
      closeScreenPeer(peerId);
    }
    screenRemotePlayer.pause();
    screenRemotePlayer.srcObject = null;
  }

  async function createScreenOfferForViewer(viewerId) {
    if (!localScreenStream) return;
    closeScreenPeer(viewerId);

    const iceServers = await getIceServers();
    const pc = new RTCPeerConnection({ iceServers });
    screenPeers.set(viewerId, pc);

    for (const track of localScreenStream.getTracks()) {
      pc.addTrack(track, localScreenStream);
    }

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        socket.emit('webrtc-ice-candidate', {
          targetId: viewerId,
          channel: 'screen',
          candidate: event.candidate
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        closeScreenPeer(viewerId);
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    socket.emit('webrtc-offer', {
      targetId: viewerId,
      channel: 'screen',
      sdp: pc.localDescription
    });
  }

  async function startDesktopScreenShare() {
    if (!canControl()) {
      showToast('Ask the Host for Co-Host control to share your screen.');
      return;
    }

    if (!supportsDisplayMedia) {
      showToast('Screen sharing requires a desktop browser.');
      return;
    }

    if (mediaState.screenSharerId && mediaState.screenSharerId !== selfId) {
      showToast(`${mediaState.screenSharerName} is already sharing their screen.`);
      return;
    }

    if (localScreenStream) return;

    // Show concise audio/permissions helper notice right when starting
    screenshareTipBanner.hidden = false;

    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: true
      });

      localScreenStream = stream;
      showingLocalPreview = false;
      screenLocalPreview.srcObject = stream;
      screenLocalPreview.hidden = true;
      toggleLocalPreviewBtn.textContent = 'Show Muted Preview';

      const [videoTrack] = stream.getVideoTracks();
      if (videoTrack) {
        videoTrack.addEventListener('ended', () => {
          stopLocalScreenShare(true);
        });
      }

      socket.emit('screenshare-start', null, async (res) => {
        if (!res || !res.ok) {
          stopLocalScreenShare(false);
          showToast(res?.error || 'Could not start screen sharing.');
          return;
        }

        if (res.mediaState) {
          mediaState = res.mediaState;
        }
        updateVoiceAndStageModeUI();
        renderParticipants();

        const viewerIds = Array.isArray(res.viewerIds) ? res.viewerIds : [];
        for (const viewerId of viewerIds) {
          try {
            await createScreenOfferForViewer(viewerId);
          } catch {
            // Continue sending offers to remaining viewers
          }
        }
      });
    } catch (err) {
      const cancelled =
        err && (err.name === 'NotAllowedError' || err.name === 'AbortError');
      if (!cancelled) {
        showToast('Unable to capture screen in this browser.');
      }
    }
  }

  function stopLocalScreenShare(notifyServer = false) {
    const hadStream = Boolean(localScreenStream);
    const wasRegisteredSharer = mediaState.screenSharerId === selfId;

    if (localScreenStream) {
      for (const track of localScreenStream.getTracks()) {
        track.stop();
      }
      localScreenStream = null;
    }

    screenLocalPreview.pause();
    screenLocalPreview.srcObject = null;
    screenLocalPreview.hidden = true;
    showingLocalPreview = false;

    closeAllScreenPeers();

    if (notifyServer && (hadStream || wasRegisteredSharer) && currentRoomCode) {
      socket.emit('screenshare-stop');
    }
  }

  modeScreenBtn.addEventListener('click', () => {
    if (mediaState.screenSharerId === selfId) return;
    startDesktopScreenShare();
  });

  modeVideoBtn.addEventListener('click', () => {
    if (!isScreenShareActive()) return;
    if (mediaState.screenSharerId === selfId) {
      stopLocalScreenShare(true);
    } else if (currentRole === 'host') {
      socket.emit('screenshare-stop');
    }
  });

  stopScreenshareStageBtn.addEventListener('click', () => {
    stopLocalScreenShare(true);
  });

  stopScreenshareToolbarBtn.addEventListener('click', () => {
    if (mediaState.screenSharerId === selfId) {
      stopLocalScreenShare(true);
    } else if (currentRole === 'host') {
      socket.emit('screenshare-stop');
    }
  });

  // ==================== INBOUND WEBRTC SIGNALING HANDLERS ====================
  socket.on('webrtc-offer', async ({ fromId, channel, sdp } = {}) => {
    if (!fromId || !sdp) return;

    if (channel === 'voice') {
      if (!inVoice) return;
      try {
        const entry = await createVoicePeerConnection(fromId, false);
        await entry.pc.setRemoteDescription(new RTCSessionDescription(sdp));
        await flushQueuedIceCandidates('voice', fromId, entry.pc);

        const answer = await entry.pc.createAnswer();
        await entry.pc.setLocalDescription(answer);
        socket.emit('webrtc-answer', {
          targetId: fromId,
          channel: 'voice',
          sdp: entry.pc.localDescription
        });
      } catch {
        closeVoicePeer(fromId);
      }
      return;
    }

    if (channel === 'screen') {
      try {
        closeAllScreenPeers();
        const iceServers = await getIceServers();
        const pc = new RTCPeerConnection({ iceServers });
        screenPeers.set(fromId, pc);

        pc.onicecandidate = (event) => {
          if (event.candidate) {
            socket.emit('webrtc-ice-candidate', {
              targetId: fromId,
              channel: 'screen',
              candidate: event.candidate
            });
          }
        };

        pc.ontrack = (event) => {
          const [remoteStream] = event.streams;
          if (!remoteStream) return;

          screenRemotePlayer.srcObject = remoteStream;
          applyRateAndVolumeToScreenPlayer();
          const playPromise = screenRemotePlayer.play();
          if (playPromise && typeof playPromise.catch === 'function') {
            playPromise.catch(() => {
              autoplayBanner.hidden = false;
            });
          }
        };

        await pc.setRemoteDescription(new RTCSessionDescription(sdp));
        await flushQueuedIceCandidates('screen', fromId, pc);

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        socket.emit('webrtc-answer', {
          targetId: fromId,
          channel: 'screen',
          sdp: pc.localDescription
        });
      } catch {
        closeScreenPeer(fromId);
      }
    }
  });

  socket.on('webrtc-answer', async ({ fromId, channel, sdp } = {}) => {
    if (!fromId || !sdp) return;

    if (channel === 'voice') {
      const entry = voicePeers.get(fromId);
      if (!entry) return;
      try {
        await entry.pc.setRemoteDescription(new RTCSessionDescription(sdp));
        await flushQueuedIceCandidates('voice', fromId, entry.pc);
      } catch {
        closeVoicePeer(fromId);
      }
      return;
    }

    if (channel === 'screen') {
      const pc = screenPeers.get(fromId);
      if (!pc) return;
      try {
        await pc.setRemoteDescription(new RTCSessionDescription(sdp));
        await flushQueuedIceCandidates('screen', fromId, pc);
      } catch {
        closeScreenPeer(fromId);
      }
    }
  });

  socket.on('webrtc-ice-candidate', async ({ fromId, channel, candidate } = {}) => {
    if (!fromId || !candidate) return;

    if (channel === 'voice') {
      const entry = voicePeers.get(fromId);
      await queueOrAddIceCandidate('voice', fromId, entry?.pc || null, candidate);
      return;
    }

    if (channel === 'screen') {
      const pc = screenPeers.get(fromId);
      await queueOrAddIceCandidate('screen', fromId, pc || null, candidate);
    }
  });

  socket.on('voice-peer-left', ({ peerId } = {}) => {
    if (peerId) {
      closeVoicePeer(peerId);
      renderParticipants();
    }
  });

  socket.on('host-muted-you', ({ hostMuted: nextHostMuted } = {}) => {
    hostMuted = Boolean(nextHostMuted);
    if (hostMuted) {
      voiceMuted = true;
      speakingPeerIds.delete(selfId);
      if (localVoiceStream) {
        for (const track of localVoiceStream.getAudioTracks()) {
          track.enabled = false;
        }
      }
      showToast('Your microphone was muted by the Host.');
    } else {
      showToast('The Host allowed you to unmute your microphone.');
    }
    updateVoiceAndStageModeUI();
    renderParticipants();
  });

  socket.on('screenshare-viewer-joined', async ({ viewerId } = {}) => {
    if (!viewerId || !localScreenStream || mediaState.screenSharerId !== selfId) return;
    try {
      await createScreenOfferForViewer(viewerId);
    } catch {
      // Ignore failed viewer connection
    }
  });

  socket.on('screenshare-started', ({ sharerId, sharerName } = {}) => {
    mediaState.screenSharerId = sharerId || null;
    mediaState.screenSharerName = sharerName || '';
    updateVoiceAndStageModeUI();
    renderParticipants();
  });

  socket.on('screenshare-stopped', () => {
    // Ensure local stream and screen peer connections are closed cleanly
    stopLocalScreenShare(false);
    closeAllScreenPeers();
    mediaState.screenSharerId = null;
    mediaState.screenSharerName = '';
    autoplayBanner.hidden = true;

    updateVoiceAndStageModeUI();
    renderParticipants();
    applyServerPlaybackState(syncedState, { forceSeek: true });
  });

  socket.on('mediaStateUpdate', (nextMediaState) => {
    if (!nextMediaState) return;
    const prevSharerId = mediaState.screenSharerId;
    mediaState = {
      voiceUsers: Array.isArray(nextMediaState.voiceUsers) ? nextMediaState.voiceUsers : [],
      screenSharerId: nextMediaState.screenSharerId || null,
      screenSharerName: nextMediaState.screenSharerName || ''
    };

    if (prevSharerId && !mediaState.screenSharerId) {
      stopLocalScreenShare(false);
      closeAllScreenPeers();
      applyServerPlaybackState(syncedState, { forceSeek: true });
    }

    updateVoiceAndStageModeUI();
    renderParticipants();
  });

  // ==================== LIVE TEXT CHAT ====================
  chatForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = chatInput.value.trim();
    if (!text || !currentRoomCode) return;
    socket.emit('chatMessage', { text });
    chatInput.value = '';
    chatInput.focus();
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

  // ==================== SHARED VIDEO PLAYERS (YOUTUBE + HTML5) ====================
  function pauseSharedVideoForScreenShare() {
    if (!html5Player.paused) {
      html5Player.pause();
    }
    if (ytPlayer && ytPlayerReady && typeof ytPlayer.pauseVideo === 'function') {
      ignoreYtEventsUntil = Date.now() + 850;
      ytPlayer.pauseVideo();
    }
  }

  function stopAllPlayers() {
    autoplayBanner.hidden = true;

    html5Player.pause();
    html5Player.removeAttribute('src');
    html5Player.load();
    html5Player.hidden = true;

    if (ytPlayer && ytPlayerReady && typeof ytPlayer.stopVideo === 'function') {
      ignoreYtEventsUntil = Date.now() + 800;
      ytPlayer.stopVideo();
    }
    youtubeWrap.hidden = true;
    emptyPlayerState.hidden = isScreenShareActive();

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
      if (syncedState.isPlaying && !isScreenShareActive()) {
        ytPlayer.loadVideoById({ videoId, startSeconds });
      } else {
        ytPlayer.cueVideoById({ videoId, startSeconds });
      }
      applyRateAndVolumeToYouTube();
      return;
    }

    if (ytPlayer) {
      return;
    }

    ytPlayer = new YT.Player('youtube-player', {
      width: '100%',
      height: '100%',
      videoId,
      playerVars: {
        autoplay: syncedState.isPlaying && !isScreenShareActive() ? 1 : 0,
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
          socket.emit('requestSync', null, (res) => {
            if (res && res.ok && res.state) {
              if (res.mediaState) mediaState = res.mediaState;
              updateVoiceAndStageModeUI();
              applyServerPlaybackState(res.state, { forceSeek: true });
            } else {
              syncActivePlayerToState({ forceSeek: true });
            }
          });
        },
        onStateChange: (event) => {
          if (syncedState.videoType !== 'youtube' || isScreenShareActive()) return;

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

  function applyRateAndVolumeToScreenPlayer() {
    screenRemotePlayer.muted = localMuted;
    screenRemotePlayer.volume = Math.max(0, Math.min(1, localVolume / 100));
  }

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

    if (isScreenShareActive()) {
      pauseSharedVideoForScreenShare();
      return;
    }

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

  function syncActivePlayerToState({ forceSeek = false, isDriftCorrection = false } = {}) {
    if (isScreenShareActive()) return;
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

  html5Player.addEventListener('loadedmetadata', () => {
    if (syncedState.videoType !== 'html5' || isScreenShareActive()) return;
    syncActivePlayerToState({ forceSeek: true });
    updateTimelineUI();
  });

  html5Player.addEventListener('click', () => {
    if (!canControl() || syncedState.videoType !== 'html5' || isScreenShareActive()) return;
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
    if (isScreenShareActive()) {
      applyRateAndVolumeToScreenPlayer();
      screenRemotePlayer.play().catch(() => {});
    } else {
      syncActivePlayerToState({ forceSeek: true });
    }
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
    if (isScreenShareActive()) return;
    syncStatusPill.textContent = 'Resyncing...';
    syncStatusPill.classList.add('resyncing');
    clearTimeout(resyncBadgeTimer);
    resyncBadgeTimer = setTimeout(() => {
      if (!isScreenShareActive()) {
        syncStatusPill.textContent = 'Synced';
        syncStatusPill.classList.remove('resyncing');
      }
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
    if (!canControl() || syncedState.videoType === 'none' || isScreenShareActive()) return;
    const currentPos = getActivePlayerTime();
    if (syncedState.isPlaying) {
      socket.emit('pause', { timestamp: currentPos });
    } else {
      socket.emit('play', { timestamp: currentPos });
    }
  }

  playPauseBtn.addEventListener('click', togglePlayPauseCommand);

  rewindBtn.addEventListener('click', () => {
    if (!canControl() || syncedState.videoType === 'none' || isScreenShareActive()) return;
    const nextPos = Math.max(0, getActivePlayerTime() - 10);
    socket.emit('seek', { timestamp: nextPos });
  });

  forwardBtn.addEventListener('click', () => {
    if (!canControl() || syncedState.videoType === 'none' || isScreenShareActive()) return;
    const duration = getActivePlayerDuration();
    const rawNext = getActivePlayerTime() + 10;
    const nextPos = duration > 0 ? Math.min(duration, rawNext) : rawNext;
    socket.emit('seek', { timestamp: nextPos });
  });

  seekSlider.addEventListener('input', () => {
    if (!canControl() || syncedState.videoType === 'none' || isScreenShareActive()) return;
    isUserSeeking = true;
    const duration = getActivePlayerDuration();
    if (duration > 0) {
      const previewSeconds = (Number(seekSlider.value) / 100) * duration;
      currentTimeLabel.textContent = formatTime(previewSeconds);
    }
  });

  seekSlider.addEventListener('change', () => {
    if (!canControl() || syncedState.videoType === 'none' || isScreenShareActive()) {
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
    if (!canControl() || syncedState.videoType === 'none' || isScreenShareActive()) return;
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

    applyRateAndVolumeToScreenPlayer();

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
    if (syncedState.videoType === 'none' || isScreenShareActive()) return;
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

  setInterval(updateTimelineUI, 400);

  setInterval(() => {
    if (
      !currentRoomCode ||
      syncedState.videoType === 'none' ||
      isUserSeeking ||
      isScreenShareActive()
    ) {
      return;
    }
    syncActivePlayerToState({ forceSeek: false, isDriftCorrection: true });
  }, 1500);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && currentRoomCode) {
      socket.emit('requestSync', null, (res) => {
        if (res && res.ok && res.state) {
          if (res.mediaState) {
            mediaState = res.mediaState;
            updateVoiceAndStageModeUI();
            renderParticipants();
          }
          applyServerPlaybackState(res.state, { forceSeek: false });
        }
      });
    }
  });

  // ==================== INBOUND PHASE 1 SOCKET EVENTS ====================
  socket.on('stateUpdate', ({ state } = {}) => {
    if (!state) return;
    applyServerPlaybackState(state, { forceSeek: true });
  });

  socket.on('driftSync', (state) => {
    if (!state || isUserSeeking || isScreenShareActive()) return;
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
      if (currentRole === 'viewer' && localScreenStream) {
        stopLocalScreenShare(false);
      }
      updateVoiceAndStageModeUI();
    }
    renderParticipants();
  });

  socket.on('roleUpdated', ({ role } = {}) => {
    if (!role) return;
    currentRole = role;
    if (currentRole === 'viewer' && localScreenStream) {
      stopLocalScreenShare(false);
    }
    updateVoiceAndStageModeUI();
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
