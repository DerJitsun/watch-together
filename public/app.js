/* global io, YT, supabase */

(() => {
  const SAMPLE_MP4_URL = 'https://media.w3.org/2010/05/sintel/trailer.mp4';
  const DRIFT_THRESHOLD_SECONDS = 2.0;
  const DEFAULT_ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];
  const SPEAKING_THRESHOLD = 16;
  const AUTH_STORAGE_KEY = 'watchtogether_auth_session';
  const ANDROID_SCREENSHARE_MSG =
    "Screen sharing isn't supported in this Android browser — you can still watch desktop screen shares, paste a YouTube/MP4 link, or grant a desktop friend Can Control to share.";

  // Read any persisted Supabase session before opening the initial Socket.io connection
  let authSession = readStoredSession();
  let authProfile = null;
  let authIsAdmin = false;
  let authCanHost = false;
  let savedRooms = [];
  let reopenReportAfterAuth = false;
  let supabaseBrowser = null;
  let publicConfig = { configured: false, supabaseUrl: '', supabasePublishableKey: '' };

  // Same-origin Socket.io connection (passes accessToken when signed in; works for guests when omitted)
  const socket = io({
    auth: {
      accessToken: authSession?.access_token || ''
    }
  });

  // ==================== DOM ELEMENTS ====================
  const landingTopbar = document.getElementById('landing-topbar');
  const authGuestBar = document.getElementById('auth-guest-bar');
  const authUserBar = document.getElementById('auth-user-bar');
  const openLoginBtn = document.getElementById('open-login-btn');
  const openSignupBtn = document.getElementById('open-signup-btn');
  const authUserNameEl = document.getElementById('auth-user-name');
  const authPlanBadgeEl = document.getElementById('auth-plan-badge');
  const adminDashboardLink = document.getElementById('admin-dashboard-link');
  const focusSavedRoomsBtn = document.getElementById('focus-saved-rooms-btn');
  const savedRoomsCountPill = document.getElementById('saved-rooms-count-pill');
  const logoutBtn = document.getElementById('logout-btn');

  const landingView = document.getElementById('landing-view');
  const roomView = document.getElementById('room-view');
  const landingAlert = document.getElementById('landing-alert');
  const displayNameInput = document.getElementById('display-name-input');

  const joinRoomForm = document.getElementById('join-room-form');
  const roomCodeInput = document.getElementById('room-code-input');

  const hostAccessTag = document.getElementById('host-access-tag');
  const createLockedPanel = document.getElementById('create-locked-panel');
  const createPendingPanel = document.getElementById('create-pending-panel');
  const checkHostingAccessBtn = document.getElementById('check-hosting-access-btn');
  const createSigninTriggerBtn = document.getElementById('create-signin-trigger-btn');
  const createUnlockedPanel = document.getElementById('create-unlocked-panel');
  const createRoomTitleInput = document.getElementById('create-room-title-input');
  const saveRoomCheckbox = document.getElementById('save-room-checkbox');
  const createDefaultUrlWrap = document.getElementById('create-default-url-wrap');
  const createDefaultUrlInput = document.getElementById('create-default-url-input');
  const createRoomBtn = document.getElementById('create-room-btn');

  const savedRoomsSection = document.getElementById('saved-rooms-section');
  const refreshSavedRoomsBtn = document.getElementById('refresh-saved-rooms-btn');
  const savedRoomsEmpty = document.getElementById('saved-rooms-empty');
  const savedRoomsListEl = document.getElementById('saved-rooms-list');

  // Auth Dialog Elements
  const authDialog = document.getElementById('auth-dialog');
  const authDialogTitle = document.getElementById('auth-dialog-title');
  const closeAuthDialogBtn = document.getElementById('close-auth-dialog-btn');
  const googleSigninBtn = document.getElementById('google-signin-btn');
  const emailAuthDetails = document.getElementById('email-auth-details');
  const switchLoginTabBtn = document.getElementById('switch-login-tab-btn');
  const switchSignupTabBtn = document.getElementById('switch-signup-tab-btn');
  const authDialogAlert = document.getElementById('auth-dialog-alert');
  const loginForm = document.getElementById('login-form');
  const loginEmailInput = document.getElementById('login-email-input');
  const loginPasswordInput = document.getElementById('login-password-input');
  const toggleLoginPwBtn = document.getElementById('toggle-login-pw-btn');
  const loginSubmitBtn = document.getElementById('login-submit-btn');
  const signupForm = document.getElementById('signup-form');
  const signupNameInput = document.getElementById('signup-name-input');
  const signupEmailInput = document.getElementById('signup-email-input');
  const signupPasswordInput = document.getElementById('signup-password-input');
  const toggleSignupPwBtn = document.getElementById('toggle-signup-pw-btn');
  const signupSubmitBtn = document.getElementById('signup-submit-btn');

  // Edit Saved Room Dialog Elements
  const editRoomDialog = document.getElementById('edit-room-dialog');
  const closeEditRoomBtn = document.getElementById('close-edit-room-btn');
  const cancelEditRoomBtn = document.getElementById('cancel-edit-room-btn');
  const editRoomAlert = document.getElementById('edit-room-alert');
  const editRoomForm = document.getElementById('edit-room-form');
  const editRoomCodeInput = document.getElementById('edit-room-code-input');
  const editRoomTitleInput = document.getElementById('edit-room-title-input');
  const editRoomUrlInput = document.getElementById('edit-room-url-input');
  const editRoomPrivateCheckbox = document.getElementById('edit-room-private-checkbox');
  const saveEditRoomBtn = document.getElementById('save-edit-room-btn');

  // Report Dialog Elements
  const openReportBtn = document.getElementById('open-report-btn');
  const reportDialog = document.getElementById('report-dialog');
  const closeReportDialogBtn = document.getElementById('close-report-dialog-btn');
  const cancelReportBtn = document.getElementById('cancel-report-btn');
  const reportDialogAlert = document.getElementById('report-dialog-alert');
  const reportGuestPrompt = document.getElementById('report-guest-prompt');
  const reportLoginTriggerBtn = document.getElementById('report-login-trigger-btn');
  const reportForm = document.getElementById('report-form');
  const reportTargetSelect = document.getElementById('report-target-select');
  const reportCategorySelect = document.getElementById('report-category-select');
  const reportNotesInput = document.getElementById('report-notes-input');
  const submitReportBtn = document.getElementById('submit-report-btn');

  // Room Header & Workspace Elements
  const activeRoomCodeEl = document.getElementById('active-room-code');
  const activeRoomTitlePill = document.getElementById('active-room-title-pill');
  const myRoleBadge = document.getElementById('my-role-badge');
  const inviteUrlSource = document.getElementById('invite-url-source');
  const copyInviteTip = document.getElementById('copy-invite-tip');
  const toggleSidebarBtn = document.getElementById('toggle-sidebar-btn');
  const toggleSidebarLabel = document.getElementById('toggle-sidebar-label');
  const leaveRoomBtn = document.getElementById('leave-room-btn');
  const roomWorkspace = document.getElementById('room-workspace');

  // Stage mode bar & screen share elements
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
  const screenAutoplayBanner = document.getElementById('screen-autoplay-banner');
  const screenAutoplayResumeBtn = document.getElementById('screen-autoplay-resume-btn');
  const autoplayBanner = document.getElementById('autoplay-banner');
  const autoplayResumeBtn = document.getElementById('autoplay-resume-btn');

  // Floating Fullscreen Bar Elements
  const stageFsBar = document.getElementById('stage-fs-bar');
  const fsPlayPauseBtn = document.getElementById('fs-play-pause-btn');
  const fsIconPlay = document.getElementById('fs-icon-play');
  const fsIconPause = document.getElementById('fs-icon-pause');
  const fsPlayPauseText = document.getElementById('fs-play-pause-text');
  const fsMuteBtn = document.getElementById('fs-mute-btn');
  const fsIconUnmuted = document.getElementById('fs-icon-unmuted');
  const fsIconMuted = document.getElementById('fs-icon-muted');
  const fsMuteText = document.getElementById('fs-mute-text');
  const fsExitBtn = document.getElementById('fs-exit-btn');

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

  // Voice bar & info modal dialog elements
  const voiceCountPill = document.getElementById('voice-count-pill');
  const selfHostMutedBadge = document.getElementById('self-host-muted-badge');
  const voiceEnableAudioBtn = document.getElementById('voice-enable-audio-btn');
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
  let currentRoomTitle = '';
  let selfId = '';
  let currentRole = 'viewer'; // 'host' | 'cohost' | 'viewer'
  let participants = [];
  let unreadChatCount = 0;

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

  // Fullscreen & pseudo-fullscreen state
  let isPseudoFullscreen = false;
  let savedScrollY = 0;
  let fullscreenGuardUntil = 0;
  let fsIdleTimer = null;

  // YouTube IFrame API state
  let ytApiReady = Boolean(window.YT && window.YT.Player);
  let ytPlayer = null;
  let ytPlayerReady = false;
  let pendingYouTubeVideoId = '';
  let ignoreYtEventsUntil = 0;

  // Phase 2 WebRTC & Media state
  const isAndroidDevice = /Android/i.test(navigator.userAgent || '');
  const supportsDisplayMedia =
    !isAndroidDevice &&
    Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function');
  const screenshareUnsupportedMsg = isAndroidDevice
    ? ANDROID_SCREENSHARE_MSG
    : 'Screen sharing requires a desktop browser';
  const voicePeers = new Map();
  const screenPeers = new Map();
  const pendingIceCandidates = new Map();
  let cachedIceServers = null;

  let mediaState = {
    voiceUsers: [],
    screenSharerId: null,
    screenSharerName: ''
  };

  let inVoice = false;
  let voiceMuted = false;
  let hostMuted = false;
  let localVoiceStream = null;
  let audioContext = null;
  let localVoiceAnalyser = null;
  let localVoiceDataArray = null;
  let localVoiceSourceNode = null;
  const speakingPeerIds = new Set();

  let localScreenStream = null;
  let showingLocalPreview = false;

  // ==================== STORAGE & SESSION HELPERS ====================
  function readStoredSession() {
    try {
      const raw = localStorage.getItem(AUTH_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.access_token === 'string') {
        return parsed;
      }
    } catch {
      // Ignore malformed storage entry
    }
    return null;
  }

  function writeStoredSession(session) {
    authSession = session || null;
    try {
      if (session) {
        localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(session));
      } else {
        localStorage.removeItem(AUTH_STORAGE_KEY);
      }
    } catch {
      // Ignore storage quota errors
    }
  }

  function syncSocketAuth(reconnectIfLanding = false) {
    const token = authSession?.access_token || '';
    socket.auth = { accessToken: token };

    if (reconnectIfLanding && !currentRoomCode) {
      socket.disconnect().connect();
      return;
    }

    if (socket.connected) {
      socket.emit('auth-sync', { accessToken: token });
    }
  }

  // ==================== INITIALIZATION & DIALOG FALLBACKS ====================
  const savedName = sessionStorage.getItem('watchtogether_display_name');
  if (savedName) {
    displayNameInput.value = savedName;
  }

  const initialParams = new URLSearchParams(window.location.search);
  const invitedRoomCode = initialParams.get('room');
  const oauthErrorParam =
    initialParams.get('error_description') || initialParams.get('error') || '';
  if (oauthErrorParam) {
    showBannerNotice(
      landingAlert,
      `Sign-in was not completed: ${oauthErrorParam}`,
      true
    );
    cleanOAuthUrlParams();
  }
  if (invitedRoomCode) {
    roomCodeInput.value = invitedRoomCode.trim().toUpperCase().slice(0, 6);
    if (!oauthErrorParam) {
      showBannerNotice(
        landingAlert,
        `Invited to room ${roomCodeInput.value}. Enter a display name and click Join Room (no login needed).`,
        false
      );
    }
    displayNameInput.focus();
  }

  if (!supportsDisplayMedia) {
    modeScreenBtn.disabled = true;
    modeScreenBtn.title = screenshareUnsupportedMsg;
    screenshareUnsupportedNote.textContent = screenshareUnsupportedMsg;
    screenshareUnsupportedNote.hidden = false;
  }

  function cleanOAuthUrlParams() {
    try {
      const cleaned = new URL(window.location.href);
      const roomKeep = cleaned.searchParams.get('room');
      for (const key of ['code', 'state', 'error', 'error_code', 'error_description']) {
        cleaned.searchParams.delete(key);
      }
      if (cleaned.hash && /access_token|error=|refresh_token/i.test(cleaned.hash)) {
        cleaned.hash = '';
      }
      if (roomKeep) {
        cleaned.searchParams.set('room', roomKeep);
      }
      window.history.replaceState({}, '', cleaned.pathname + cleaned.search + cleaned.hash);
    } catch {
      // Ignore history API errors
    }
  }

  if (!('commandForElement' in HTMLButtonElement.prototype) && openInfoDialogBtn && roomInfoDialog) {
    openInfoDialogBtn.addEventListener('click', () => {
      roomInfoDialog.showModal();
    });
  }

  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const isOutsideDialog = (e, dialog) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    for (const dlg of document.querySelectorAll('dialog[closedby="any"]')) {
      let pressedOutside = false;
      dlg.addEventListener('pointerdown', (e) => {
        pressedOutside = isOutsideDialog(e, dlg);
      });
      dlg.addEventListener('pointerup', (e) => {
        if (pressedOutside && isOutsideDialog(e, dlg)) {
          dlg.close();
        }
      });
    }
  }

  window.onYouTubeIframeAPIReady = () => {
    ytApiReady = true;
    if (pendingYouTubeVideoId) {
      ensureYouTubePlayer(pendingYouTubeVideoId);
    }
  };

  // ==================== GENERIC UI HELPERS ====================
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

  function getPlanLabel(plan) {
    return plan === 'host_pro' ? 'Host Pro' : 'Free';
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

  function showBannerNotice(el, message, isError = true) {
    if (!el) return;
    if (!message) {
      el.hidden = true;
      el.textContent = '';
      return;
    }
    el.hidden = false;
    el.textContent = message;
    el.style.backgroundColor = isError ? 'var(--red-50)' : 'var(--blue-50)';
    el.style.borderColor = isError ? 'var(--red-200)' : 'var(--blue-200)';
    el.style.color = isError ? 'var(--red-600)' : 'var(--blue-700)';
  }

  function getValidatedDisplayName() {
    const fallbackProfileName = authProfile?.display_name || '';
    const name = displayNameInput.value.trim() || fallbackProfileName;
    if (!name) {
      showBannerNotice(
        landingAlert,
        'Please enter a display name before entering a room.',
        true
      );
      displayNameInput.focus();
      return null;
    }
    displayNameInput.value = name;
    sessionStorage.setItem('watchtogether_display_name', name);
    return name;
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

  // ==================== PHASE 3: AUTHENTICATION & SAVED ROOMS ====================
  function updateAuthUI() {
    const signedIn = Boolean(authSession?.access_token && authProfile);
    const canHostNow = signedIn && authCanHost;

    authGuestBar.hidden = signedIn;
    authUserBar.hidden = !signedIn;
    if (adminDashboardLink) {
      adminDashboardLink.hidden = !(signedIn && authIsAdmin);
    }

    createLockedPanel.hidden = signedIn;
    if (createPendingPanel) {
      createPendingPanel.hidden = !(signedIn && !authCanHost);
    }
    createUnlockedPanel.hidden = !canHostNow;
    savedRoomsSection.hidden = !canHostNow;
    focusSavedRoomsBtn.hidden = !canHostNow;

    createRoomBtn.disabled = !canHostNow;
    saveRoomCheckbox.disabled = !canHostNow;
    createRoomTitleInput.disabled = !canHostNow;
    createDefaultUrlInput.disabled = !canHostNow;

    if (!signedIn) {
      hostAccessTag.textContent = 'Account required';
      hostAccessTag.classList.remove('is-unlocked');
    } else if (canHostNow) {
      hostAccessTag.textContent = 'Ready to host';
      hostAccessTag.classList.add('is-unlocked');
    } else {
      hostAccessTag.textContent = 'Access pending';
      hostAccessTag.classList.remove('is-unlocked');
    }

    if (signedIn) {
      authUserNameEl.textContent = authProfile.display_name || 'Member';
      const plan = authProfile.plan || 'free';
      authPlanBadgeEl.textContent = getPlanLabel(plan);
      authPlanBadgeEl.className = `plan-badge plan-${plan}`;

      if (!displayNameInput.value.trim() && authProfile.display_name) {
        displayNameInput.value = authProfile.display_name;
      }
    }

    renderSavedRoomsList();
  }

  function openAuthDialog(mode = 'login', noticeMessage = '', isError = false, expandEmail = false) {
    switchAuthTab(mode);
    if (emailAuthDetails && expandEmail) {
      emailAuthDetails.open = true;
    }
    showBannerNotice(authDialogAlert, noticeMessage, isError);
    if (!authDialog.open) {
      authDialog.showModal();
    }
  }

  if (googleSigninBtn) {
    googleSigninBtn.addEventListener('click', async () => {
      showBannerNotice(authDialogAlert, '');
      if (!supabaseBrowser) {
        showBannerNotice(
          authDialogAlert,
          publicConfig.configured
            ? 'Google Sign-In failed to initialize. Refresh the page and try again.'
            : 'Account features are not configured yet. Guests can still join existing rooms by code.',
          true
        );
        return;
      }

      googleSigninBtn.disabled = true;
      try {
        const redirectTo = window.location.origin + window.location.pathname + window.location.search;
        const { error } = await supabaseBrowser.auth.signInWithOAuth({
          provider: 'google',
          options: { redirectTo }
        });
        if (error) {
          showBannerNotice(
            authDialogAlert,
            error.message || 'Could not start Google Sign-In.',
            true
          );
          googleSigninBtn.disabled = false;
        }
      } catch {
        showBannerNotice(authDialogAlert, 'Unable to start Google Sign-In.', true);
        googleSigninBtn.disabled = false;
      }
    });
  }

  function switchAuthTab(mode) {
    const isLogin = mode !== 'signup';
    switchLoginTabBtn.classList.toggle('is-active', isLogin);
    switchLoginTabBtn.setAttribute('aria-pressed', String(isLogin));
    switchSignupTabBtn.classList.toggle('is-active', !isLogin);
    switchSignupTabBtn.setAttribute('aria-pressed', String(!isLogin));

    loginForm.hidden = !isLogin;
    signupForm.hidden = isLogin;
    authDialogTitle.textContent = isLogin
      ? 'Log In to WatchTogether'
      : 'Create a WatchTogether Account';
    showBannerNotice(authDialogAlert, '');
  }

  function wirePasswordToggle(button, input) {
    button.addEventListener('click', () => {
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      button.setAttribute('aria-pressed', String(!showing));
      button.textContent = showing ? 'Show' : 'Hide';
    });
  }

  wirePasswordToggle(toggleLoginPwBtn, loginPasswordInput);
  wirePasswordToggle(toggleSignupPwBtn, signupPasswordInput);

  openLoginBtn.addEventListener('click', () => openAuthDialog('login'));
  openSignupBtn.addEventListener('click', () => openAuthDialog('signup'));
  createSigninTriggerBtn.addEventListener('click', () => openAuthDialog('login'));
  closeAuthDialogBtn.addEventListener('click', () => authDialog.close());
  switchLoginTabBtn.addEventListener('click', () => switchAuthTab('login'));
  switchSignupTabBtn.addEventListener('click', () => switchAuthTab('signup'));

  if (checkHostingAccessBtn) {
    checkHostingAccessBtn.addEventListener('click', async () => {
      checkHostingAccessBtn.disabled = true;
      try {
        await verifyAndApplyActiveSession();
        if (authCanHost) {
          showToast('Hosting access is now enabled!');
        } else {
          showToast('Still waiting for hosting access from the admin.');
        }
      } finally {
        checkHostingAccessBtn.disabled = false;
      }
    });
  }

  focusSavedRoomsBtn.addEventListener('click', () => {
    savedRoomsSection.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });

  saveRoomCheckbox.addEventListener('change', () => {
    createDefaultUrlWrap.hidden = !saveRoomCheckbox.checked;
  });

  async function tryRefreshSession() {
    if (!authSession?.refresh_token) return false;
    try {
      const res = await fetch('/api/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: authSession.refresh_token })
      });
      if (!res.ok) {
        return false;
      }
      const data = await res.json();
      if (data?.session && data?.profile) {
        writeStoredSession(data.session);
        authProfile = data.profile;
        syncSocketAuth(false);
        updateAuthUI();
        return true;
      }
    } catch {
      // Ignore transient network errors
    }
    return false;
  }

  async function authorizedFetch(url, options = {}) {
    if (!authSession?.access_token) {
      return { res: null, data: { error: 'Please log in first.' }, status: 401 };
    }

    // Proactively refresh if token expires within 60 seconds
    const nowSec = Math.floor(Date.now() / 1000);
    if (authSession.expires_at && authSession.expires_at - nowSec < 60) {
      await tryRefreshSession();
    }

    const buildHeaders = () => ({
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
      Authorization: `Bearer ${authSession.access_token}`
    });

    let res = await fetch(url, { ...options, headers: buildHeaders() });
    if (res.status === 401 && authSession?.refresh_token) {
      const refreshed = await tryRefreshSession();
      if (refreshed) {
        res = await fetch(url, { ...options, headers: buildHeaders() });
      }
    }

    let data = {};
    try {
      data = await res.json();
    } catch {
      data = {};
    }

    return { res, data, status: res.status };
  }

  async function initBrowserSupabaseAndSession() {
    updateAuthUI();

    try {
      const cfgRes = await fetch('/api/public-config', { cache: 'no-store' });
      if (cfgRes.ok) {
        publicConfig = await cfgRes.json();
      }
    } catch {
      publicConfig = { configured: false, supabaseUrl: '', supabasePublishableKey: '' };
    }

    if (
      publicConfig.configured &&
      publicConfig.supabaseUrl &&
      publicConfig.supabasePublishableKey &&
      window.supabase &&
      typeof window.supabase.createClient === 'function'
    ) {
      supabaseBrowser = window.supabase.createClient(
        publicConfig.supabaseUrl,
        publicConfig.supabasePublishableKey,
        {
          auth: {
            flowType: 'pkce',
            detectSessionInUrl: true,
            persistSession: true,
            autoRefreshToken: true
          }
        }
      );

      // Register listener BEFORE getSession() so returning PKCE ?code= exchanges do not race
      supabaseBrowser.auth.onAuthStateChange(async (event, nextSession) => {
        if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'INITIAL_SESSION') {
          if (nextSession?.access_token) {
            const hadDifferentToken = authSession?.access_token !== nextSession.access_token;
            writeStoredSession({
              access_token: nextSession.access_token,
              refresh_token: nextSession.refresh_token,
              expires_at: nextSession.expires_at,
              expires_in: nextSession.expires_in
            });

            if (hadDifferentToken || !authProfile) {
              await verifyAndApplyActiveSession();
            }

            if (event === 'SIGNED_IN') {
              cleanOAuthUrlParams();
              if (authDialog.open) {
                authDialog.close();
              }
              if (reopenReportAfterAuth && currentRoomCode) {
                reopenReportAfterAuth = false;
                openReportModal();
              }
            }
          }
        } else if (event === 'SIGNED_OUT') {
          writeStoredSession(null);
          authProfile = null;
          authIsAdmin = false;
          authCanHost = false;
          savedRooms = [];
          syncSocketAuth(!currentRoomCode);
          updateAuthUI();
        }
      });

      try {
        const { data, error } = await supabaseBrowser.auth.getSession();
        if (error) {
          cleanOAuthUrlParams();
          showBannerNotice(landingAlert, `Sign-in failed: ${error.message}`, true);
        } else if (data?.session?.access_token) {
          writeStoredSession({
            access_token: data.session.access_token,
            refresh_token: data.session.refresh_token,
            expires_at: data.session.expires_at,
            expires_in: data.session.expires_in
          });
          cleanOAuthUrlParams();
        }
      } catch {
        // Ignore transient session read errors
      }
    }

    await verifyAndApplyActiveSession();
  }

  async function verifyAndApplyActiveSession() {
    if (!authSession?.access_token) {
      updateAuthUI();
      return;
    }

    try {
      const { status, data } = await authorizedFetch('/api/auth/me');
      if (status === 503) {
        authProfile = null;
        authIsAdmin = false;
        authCanHost = false;
        updateAuthUI();
        return;
      }

      if (status !== 200 || !data?.profile) {
        writeStoredSession(null);
        authProfile = null;
        authIsAdmin = false;
        authCanHost = false;
        syncSocketAuth(!currentRoomCode);
        updateAuthUI();
        return;
      }

      if (data.isGloballyBanned || data.profile.is_banned) {
        writeStoredSession(null);
        authProfile = null;
        authIsAdmin = false;
        authCanHost = false;
        syncSocketAuth(!currentRoomCode);
        updateAuthUI();
        showBannerNotice(landingAlert, 'Your account has been suspended.', true);
        return;
      }

      authProfile = data.profile;
      authIsAdmin = Boolean(data.isAdmin);
      authCanHost = Boolean(data.canHost);
      syncSocketAuth(false);
      updateAuthUI();
      if (authCanHost) {
        await fetchSavedRooms();
      } else {
        savedRooms = [];
        renderSavedRoomsList();
      }
    } catch {
      // Network error on load; keep UI usable for guest joining
    }
  }

  // Background token refresh check every 4 minutes
  setInterval(() => {
    if (!authSession?.expires_at || !authSession?.refresh_token) return;
    const nowSec = Math.floor(Date.now() / 1000);
    if (authSession.expires_at - nowSec < 300) {
      tryRefreshSession();
    }
  }, 4 * 60_000);

  loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    showBannerNotice(authDialogAlert, '');
    loginSubmitBtn.disabled = true;

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: loginEmailInput.value.trim(),
          password: loginPasswordInput.value
        })
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok || !data?.session || !data?.profile) {
        showBannerNotice(
          authDialogAlert,
          data?.error || 'Unable to log in. Check your credentials.',
          true
        );
        return;
      }

      writeStoredSession(data.session);
      authProfile = data.profile;
      loginPasswordInput.value = '';
      syncSocketAuth(!currentRoomCode);
      await verifyAndApplyActiveSession();
      authDialog.close();

      if (reopenReportAfterAuth && currentRoomCode) {
        reopenReportAfterAuth = false;
        openReportModal();
      }
    } catch {
      showBannerNotice(authDialogAlert, 'Network error while logging in.', true);
    } finally {
      loginSubmitBtn.disabled = false;
    }
  });

  signupForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    showBannerNotice(authDialogAlert, '');
    signupSubmitBtn.disabled = true;

    try {
      const email = signupEmailInput.value.trim();
      const displayName = signupNameInput.value.trim();
      const password = signupPasswordInput.value;

      const res = await fetch('/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, displayName })
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        showBannerNotice(
          authDialogAlert,
          data?.error || 'Could not create account.',
          true
        );
        return;
      }

      signupPasswordInput.value = '';

      if (data.confirmationRequired) {
        loginEmailInput.value = email;
        switchAuthTab('login');
        showBannerNotice(
          authDialogAlert,
          data.message || 'Check your email inbox to confirm your account, then log in.',
          false
        );
        return;
      }

      if (data.session && data.profile) {
        writeStoredSession(data.session);
        authProfile = data.profile;
        syncSocketAuth(!currentRoomCode);
        await verifyAndApplyActiveSession();
        authDialog.close();

        if (reopenReportAfterAuth && currentRoomCode) {
          reopenReportAfterAuth = false;
          openReportModal();
        }
      }
    } catch {
      showBannerNotice(authDialogAlert, 'Network error while creating account.', true);
    } finally {
      signupSubmitBtn.disabled = false;
    }
  });

  logoutBtn.addEventListener('click', async () => {
    const token = authSession?.access_token || '';
    if (supabaseBrowser) {
      try {
        await supabaseBrowser.auth.signOut({ scope: 'local' });
      } catch {
        // Continue clearing local state
      }
    }
    writeStoredSession(null);
    authProfile = null;
    authIsAdmin = false;
    authCanHost = false;
    savedRooms = [];
    syncSocketAuth(true);
    updateAuthUI();

    if (token) {
      fetch('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` }
      }).catch(() => {});
    }
  });

  // ==================== SAVED ROOMS CRUD ====================
  async function fetchSavedRooms() {
    if (!authSession?.access_token || !authProfile) {
      savedRooms = [];
      renderSavedRoomsList();
      return;
    }

    const { status, data } = await authorizedFetch('/api/rooms/mine');
    if (status === 200 && Array.isArray(data?.rooms)) {
      savedRooms = data.rooms;
    }
    renderSavedRoomsList();
  }

  refreshSavedRoomsBtn.addEventListener('click', () => {
    fetchSavedRooms();
  });

  function renderSavedRoomsList() {
    savedRoomsCountPill.textContent = String(savedRooms.length);
    savedRoomsEmpty.hidden = savedRooms.length > 0;

    const items = savedRooms.map((room) => {
      const li = document.createElement('li');
      li.className = 'saved-room-row';

      const meta = document.createElement('div');
      meta.className = 'saved-room-meta';

      const titleLine = document.createElement('div');
      titleLine.className = 'saved-room-title-line';

      const titleEl = document.createElement('span');
      titleEl.className = 'saved-room-title';
      titleEl.textContent = room.title || 'Untitled Room';

      const codeEl = document.createElement('code');
      codeEl.className = 'saved-room-code';
      codeEl.textContent = room.code;

      titleLine.append(titleEl, codeEl);

      if (room.isLive) {
        const liveEl = document.createElement('span');
        liveEl.className = 'saved-room-live';
        liveEl.textContent = `Live (${room.liveParticipantCount || 1})`;
        titleLine.append(liveEl);
      }

      meta.append(titleLine);

      if (room.default_video_url) {
        const sub = document.createElement('span');
        sub.className = 'saved-room-sub';
        sub.textContent = `Default media: ${room.default_video_url}`;
        meta.append(sub);
      }

      const actions = document.createElement('div');
      actions.className = 'saved-room-actions';

      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'btn btn-primary btn-xs';
      openBtn.textContent = room.isLive ? 'Rejoin as Host' : 'Open Room';
      openBtn.addEventListener('click', () => {
        openSavedRoom(room.code);
      });

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn btn-secondary btn-xs';
      editBtn.textContent = 'Edit';
      editBtn.addEventListener('click', () => {
        openEditSavedRoomDialog(room);
      });

      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'btn btn-danger-outline btn-xs';
      deleteBtn.textContent = 'Delete';
      deleteBtn.addEventListener('click', () => {
        deleteSavedRoom(room.code);
      });

      actions.append(openBtn, editBtn, deleteBtn);
      li.append(meta, actions);
      return li;
    });

    savedRoomsListEl.replaceChildren(...items);
  }

  function openSavedRoom(code) {
    const displayName = getValidatedDisplayName();
    if (!displayName) return;

    socket.emit(
      'create-room',
      {
        roomCode: code,
        displayName,
        accessToken: authSession?.access_token || ''
      },
      (res) => {
        if (!res || !res.ok) {
          if (res?.code === 'AUTH_REQUIRED') {
            openAuthDialog('login', res.error, true);
            return;
          }
          showBannerNotice(landingAlert, res?.error || 'Unable to open saved room.', true);
          return;
        }
        enterRoomUI({
          roomCode: res.roomCode,
          roomTitle: res.roomTitle,
          selfSocketId: res.selfId,
          role: res.role,
          state: res.state,
          participantsList: res.participants,
          initialMediaState: res.mediaState
        });
      }
    );
  }

  function openEditSavedRoomDialog(room) {
    editRoomCodeInput.value = room.code;
    editRoomTitleInput.value = room.title || '';
    editRoomUrlInput.value = room.default_video_url || '';
    editRoomPrivateCheckbox.checked = room.is_private !== false;
    showBannerNotice(editRoomAlert, '');
    editRoomDialog.showModal();
  }

  closeEditRoomBtn.addEventListener('click', () => editRoomDialog.close());
  cancelEditRoomBtn.addEventListener('click', () => editRoomDialog.close());

  editRoomForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const code = editRoomCodeInput.value;
    if (!code) return;

    saveEditRoomBtn.disabled = true;
    showBannerNotice(editRoomAlert, '');

    try {
      const { status, data } = await authorizedFetch(`/api/rooms/${encodeURIComponent(code)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title: editRoomTitleInput.value.trim(),
          default_video_url: editRoomUrlInput.value.trim(),
          is_private: editRoomPrivateCheckbox.checked
        })
      });

      if (status !== 200 || !data?.ok) {
        showBannerNotice(editRoomAlert, data?.error || 'Could not update saved room.', true);
        return;
      }

      await fetchSavedRooms();
      editRoomDialog.close();
    } catch {
      showBannerNotice(editRoomAlert, 'Network error updating saved room.', true);
    } finally {
      saveEditRoomBtn.disabled = false;
    }
  });

  async function deleteSavedRoom(code) {
    const { status, data } = await authorizedFetch(`/api/rooms/${encodeURIComponent(code)}`, {
      method: 'DELETE'
    });
    if (status !== 200 || !data?.ok) {
      showBannerNotice(landingAlert, data?.error || 'Could not delete saved room.', true);
      return;
    }
    await fetchSavedRooms();
  }

  // ==================== PHASE 3: MODERATION REPORT DIALOG ====================
  function openReportModal() {
    if (!currentRoomCode) return;
    showBannerNotice(reportDialogAlert, '');

    const signedIn = Boolean(authSession?.access_token && authProfile);
    reportGuestPrompt.hidden = signedIn;
    reportForm.hidden = !signedIn;

    if (signedIn) {
      const options = [];
      const generalOption = document.createElement('option');
      generalOption.value = '';
      generalOption.textContent = `General room (${currentRoomCode}) / shared content`;
      options.push(generalOption);

      for (const person of participants) {
        if (person.id === selfId) continue;
        const opt = document.createElement('option');
        // Encode verified userId (if signed in) + display name safely
        opt.value = JSON.stringify({
          userId: person.userId || '',
          name: person.name || 'Guest'
        });
        opt.textContent = `${person.name}${person.isGuest ? ' (Guest)' : ''}`;
        options.push(opt);
      }

      reportTargetSelect.replaceChildren(...options);
      reportNotesInput.value = '';
    }

    if (!reportDialog.open) {
      reportDialog.showModal();
    }
  }

  openReportBtn.addEventListener('click', openReportModal);
  closeReportDialogBtn.addEventListener('click', () => reportDialog.close());
  cancelReportBtn.addEventListener('click', () => reportDialog.close());

  reportLoginTriggerBtn.addEventListener('click', () => {
    reopenReportAfterAuth = true;
    reportDialog.close();
    openAuthDialog('login', 'Log in or create an account to submit your report.', false);
  });

  reportForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!currentRoomCode) return;

    submitReportBtn.disabled = true;
    showBannerNotice(reportDialogAlert, '');

    let reportedUserId = '';
    let reportedDisplayName = '';
    if (reportTargetSelect.value) {
      try {
        const parsed = JSON.parse(reportTargetSelect.value);
        reportedUserId = parsed.userId || '';
        reportedDisplayName = parsed.name || '';
      } catch {
        // Ignore
      }
    }

    const category = reportCategorySelect.value;
    const notes = reportNotesInput.value.trim();
    const combinedReason = notes ? `${category} — ${notes}` : category;

    try {
      const { status, data } = await authorizedFetch('/api/reports', {
        method: 'POST',
        body: JSON.stringify({
          roomCode: currentRoomCode,
          reason: combinedReason.slice(0, 300),
          reportedUserId,
          reportedDisplayName
        })
      });

      if (status !== 201 || !data?.ok) {
        showBannerNotice(
          reportDialogAlert,
          data?.error || 'Could not submit report.',
          true
        );
        return;
      }

      reportDialog.close();
      showToast(data.message || 'Report submitted for moderation review.');
    } catch {
      showBannerNotice(reportDialogAlert, 'Network error submitting report.', true);
    } finally {
      submitReportBtn.disabled = false;
    }
  });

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
      // Fallback to Google STUN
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
        // Ignore stale candidate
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
    if (!message) return;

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
    roomTitle = '',
    selfSocketId,
    role,
    state,
    participantsList,
    initialMediaState
  }) {
    currentRoomCode = roomCode;
    currentRoomTitle = roomTitle || '';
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
    if (currentRoomTitle) {
      activeRoomTitlePill.textContent = currentRoomTitle;
      activeRoomTitlePill.hidden = false;
    } else {
      activeRoomTitlePill.textContent = '';
      activeRoomTitlePill.hidden = true;
    }

    chatMessagesEl.replaceChildren();
    toastRegion.replaceChildren();

    landingTopbar.hidden = true;
    landingView.hidden = true;
    roomView.hidden = false;
    showBannerNotice(landingAlert, '');

    // Reset sidebar to active Chat tab on room entry
    activateSidebarTab(tabChat);
    getIceServers();

    renderParticipants();
    updateVoiceAndStageModeUI();
    updateRoleAndPermissionsUI();
    applyServerPlaybackState(state, { forceSeek: true });
  }

  function resetToLanding(alertMessage = '') {
    if (isStageFullscreen()) {
      exitStageFullscreen();
    }
    cleanupLocalVoice(false);
    stopLocalScreenShare(false);
    closeAllScreenPeers();
    stopAllPlayers();

    currentRoomCode = '';
    currentRoomTitle = '';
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
    if (reportDialog.open) reportDialog.close();

    roomView.hidden = true;
    landingTopbar.hidden = false;
    landingView.hidden = false;
    showBannerNotice(landingAlert, alertMessage, Boolean(alertMessage));

    if (authSession?.access_token && authProfile) {
      fetchSavedRooms();
    }
  }

  // ==================== CREATE / JOIN / LEAVE EVENTS ====================
  createRoomBtn.addEventListener('click', () => {
    if (!authSession?.access_token || !authProfile) {
      openAuthDialog('login', 'Please log in or sign up to create and host a room.', true);
      return;
    }

    if (!authCanHost) {
      showBannerNotice(
        landingAlert,
        "Your account doesn't have hosting access yet. Ask the admin to enable it—you can still join rooms using an invite link.",
        true
      );
      return;
    }

    const displayName = getValidatedDisplayName();
    if (!displayName) return;

    const saveRoom = saveRoomCheckbox.checked;
    const title = createRoomTitleInput.value.trim();
    const defaultVideoUrl = saveRoom ? createDefaultUrlInput.value.trim() : '';

    createRoomBtn.disabled = true;
    socket.emit(
      'create-room',
      {
        displayName,
        title,
        saveRoom,
        defaultVideoUrl,
        accessToken: authSession.access_token
      },
      (res) => {
        createRoomBtn.disabled = false;
        if (!res || !res.ok) {
          if (res?.code === 'AUTH_REQUIRED') {
            openAuthDialog('login', res.error, true);
            return;
          }
          showBannerNotice(landingAlert, res?.error || 'Could not create room.', true);
          return;
        }

        createRoomTitleInput.value = '';
        createDefaultUrlInput.value = '';

        enterRoomUI({
          roomCode: res.roomCode,
          roomTitle: res.roomTitle,
          selfSocketId: res.selfId,
          role: res.role,
          state: res.state,
          participantsList: res.participants,
          initialMediaState: res.mediaState
        });
      }
    );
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
      showBannerNotice(landingAlert, 'Please enter a valid 6-character room code.', true);
      roomCodeInput.focus();
      return;
    }

    socket.emit(
      'join-room',
      {
        roomCode,
        displayName,
        accessToken: authSession?.access_token || ''
      },
      (res) => {
        if (!res || !res.ok) {
          showBannerNotice(landingAlert, res?.error || 'Unable to join room.', true);
          return;
        }
        enterRoomUI({
          roomCode: res.roomCode,
          roomTitle: res.roomTitle,
          selfSocketId: res.selfId,
          role: res.role,
          state: res.state,
          participantsList: res.participants,
          initialMediaState: res.mediaState
        });
      }
    );
  });

  leaveRoomBtn.addEventListener('click', () => {
    cleanupLocalVoice(true);
    stopLocalScreenShare(true);
    socket.emit('leaveRoom');
    resetToLanding('');
  });

  function syncSidebarToggleUI() {
    const collapsed = roomWorkspace.classList.contains('sidebar-collapsed');
    toggleSidebarBtn.setAttribute('aria-expanded', String(!collapsed));
    toggleSidebarLabel.textContent = collapsed ? 'Show Panel' : 'Hide Panel';
  }

  toggleSidebarBtn.addEventListener('click', () => {
    roomWorkspace.classList.toggle('sidebar-collapsed');
    syncSidebarToggleUI();
    if (!roomWorkspace.classList.contains('sidebar-collapsed') && tabChat.getAttribute('aria-selected') === 'true') {
      clearUnreadChat();
    }
  });

  window.addEventListener('resize', syncSidebarToggleUI);
  window.addEventListener('orientationchange', syncSidebarToggleUI);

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

    modeVideoBtn.disabled = !allowed && screenActive;
    if (!supportsDisplayMedia) {
      modeScreenBtn.disabled = true;
      modeScreenBtn.title = screenshareUnsupportedMsg;
      screenshareUnsupportedNote.textContent = screenshareUnsupportedMsg;
      screenshareUnsupportedNote.hidden = false;
    } else {
      screenshareUnsupportedNote.hidden = true;
      const otherIsSharing = screenActive && mediaState.screenSharerId !== selfId;
      modeScreenBtn.disabled = !allowed || otherIsSharing;
      modeScreenBtn.title = !allowed
        ? 'Ask the host for Co-Host control to share your screen'
        : otherIsSharing
          ? `${mediaState.screenSharerName} is currently sharing their screen`
          : '';
    }

    screenshareTipToggleBtn.hidden = !allowed;

    videoLoaderForm.hidden = screenActive;
    videoUrlInput.disabled = !allowed;
    loadVideoBtn.disabled = !allowed;
    sampleMp4Btn.disabled = !allowed;
    videoUrlInput.placeholder = allowed
      ? 'Paste a YouTube link or direct .mp4 / .webm video URL...'
      : 'Ask the host for control to load a video URL';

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

    updatePlayButtonVisual(syncedState.isPlaying);
  }

  function updateVoiceAndStageModeUI() {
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

    const screenMeshCount = mediaState.screenSharerId ? participants.length : 0;
    const peakMeshUsers = Math.max(activeVoiceCount, screenMeshCount);
    meshBandwidthNote.hidden = peakMeshUsers <= 6;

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

      if (person.isGuest) {
        const guestTag = document.createElement('span');
        guestTag.className = 'guest-badge';
        guestTag.textContent = 'Guest';
        nameLine.append(guestTag);
      }

      const roleBadge = document.createElement('span');
      roleBadge.className = `role-badge role-${person.role}`;
      roleBadge.textContent = getRoleLabel(person.role);
      nameLine.append(roleBadge);

      info.append(nameLine);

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

  setInterval(() => {
    if (!currentRoomCode || mediaState.voiceUsers.length === 0) {
      if (speakingPeerIds.size > 0) {
        speakingPeerIds.clear();
        updateSpeakingDOMInPlace();
      }
      return;
    }

    let changed = false;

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
      const voicePlayPromise = audioEl.play();
      if (voicePlayPromise && typeof voicePlayPromise.catch === 'function') {
        voicePlayPromise.catch(() => {
          if (voiceEnableAudioBtn) {
            voiceEnableAudioBtn.hidden = false;
          }
        });
      }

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
      // Ignore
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
      // Ignore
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

    if (voiceEnableAudioBtn) {
      voiceEnableAudioBtn.hidden = true;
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
      showToast('Voice chat requires HTTPS or a local browser with microphone support.');
      return;
    }

    voiceJoinLeaveBtn.disabled = true;
    // Resume AudioContext synchronously inside the user tap gesture (required on iOS/mobile Safari)
    ensureAudioContext();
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

  if (voiceEnableAudioBtn) {
    voiceEnableAudioBtn.addEventListener('click', () => {
      ensureAudioContext();
      voiceEnableAudioBtn.hidden = true;
      for (const entry of voicePeers.values()) {
        if (entry.audioEl && entry.audioEl.paused) {
          entry.audioEl.play().catch(() => {
            voiceEnableAudioBtn.hidden = false;
          });
        }
      }
    });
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
      // Ignore
    }
  }

  function closeAllScreenPeers() {
    for (const peerId of Array.from(screenPeers.keys())) {
      closeScreenPeer(peerId);
    }
    screenRemotePlayer.pause();
    screenRemotePlayer.srcObject = null;
    if (screenAutoplayBanner) {
      screenAutoplayBanner.hidden = true;
    }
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
      showToast(screenshareUnsupportedMsg);
      return;
    }

    if (mediaState.screenSharerId && mediaState.screenSharerId !== selfId) {
      showToast(`${mediaState.screenSharerName} is already sharing their screen.`);
      return;
    }

    if (localScreenStream) return;

    screenshareTipBanner.hidden = false;

    try {
      let stream;
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: true
        });
      } catch (audioErr) {
        // On some browsers/tablets, requesting audio fails even when video-only screen share works
        if (
          audioErr &&
          (audioErr.name === 'NotAllowedError' || audioErr.name === 'AbortError')
        ) {
          throw audioErr;
        }
        stream = await navigator.mediaDevices.getDisplayMedia({ video: true });
        showToast('Screen sharing started in video-only mode (audio capture unavailable).');
      }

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
      stopLocalScreenShare(false);
      const errName = err?.name || '';
      const cancelled = errName === 'NotAllowedError' || errName === 'AbortError';
      if (errName === 'NotSupportedError' || errName === 'TypeError') {
        showToast('Screen sharing is not supported in this browser.');
      } else if (!cancelled) {
        showToast('Unable to capture screen in this browser.');
      } else {
        showToast('Screen share canceled.');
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
              if (screenAutoplayBanner) {
                screenAutoplayBanner.hidden = false;
              } else {
                autoplayBanner.hidden = false;
              }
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
      // Ignore
    }
  });

  socket.on('screenshare-started', ({ sharerId, sharerName } = {}) => {
    mediaState.screenSharerId = sharerId || null;
    mediaState.screenSharerName = sharerName || '';
    updateVoiceAndStageModeUI();
    renderParticipants();
  });

  socket.on('screenshare-stopped', () => {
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
        fs: 1,
        origin: window.location.origin
      },
      events: {
        onReady: () => {
          ytPlayerReady = true;
          const ytIframe = youtubeWrap.querySelector('iframe');
          if (ytIframe) {
            ytIframe.setAttribute('allowfullscreen', '');
            ytIframe.setAttribute('allow', 'autoplay; fullscreen; encrypted-media; picture-in-picture');
          }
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
              // Ignore transient pauses caused by entering/exiting fullscreen or backgrounding the tab
              if (Date.now() < fullscreenGuardUntil || document.hidden) {
                return;
              }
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

  function setMediaVolumeSafely(mediaEl, fraction) {
    try {
      mediaEl.volume = Math.max(0, Math.min(1, fraction));
    } catch {
      // iOS Safari treats HTMLMediaElement.volume as read-only; mute still works
    }
  }

  function applyRateAndVolumeToHtml5() {
    html5Player.playbackRate = syncedState.playbackRate;
    html5Player.muted = localMuted;
    setMediaVolumeSafely(html5Player, localVolume / 100);
  }

  function applyRateAndVolumeToScreenPlayer() {
    screenRemotePlayer.muted = localMuted;
    setMediaVolumeSafely(screenRemotePlayer, localVolume / 100);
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

  if (screenAutoplayResumeBtn) {
    screenAutoplayResumeBtn.addEventListener('click', () => {
      screenAutoplayBanner.hidden = true;
      localMuted = false;
      applyLocalAudioSettings();
      screenRemotePlayer.play().catch(() => {
        screenRemotePlayer.muted = true;
        screenRemotePlayer.play().catch(() => {});
      });
    });
  }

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
    const playing = Boolean(isPlaying);
    iconPlay.hidden = playing;
    iconPause.hidden = !playing;
    playPauseText.textContent = playing ? 'Pause' : 'Play';
    playPauseBtn.setAttribute('aria-label', playing ? 'Pause video' : 'Play video');

    if (fsPlayPauseBtn && fsIconPlay && fsIconPause && fsPlayPauseText) {
      fsIconPlay.hidden = playing;
      fsIconPause.hidden = !playing;
      fsPlayPauseText.textContent = playing ? 'Pause' : 'Play';
      fsPlayPauseBtn.setAttribute('aria-label', playing ? 'Pause video' : 'Play video');
      const showFsPlay = canControl() && syncedState.videoType !== 'none' && !isScreenShareActive();
      fsPlayPauseBtn.hidden = !showFsPlay;
    }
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
    const mutedDisplay = localMuted || localVolume === 0;
    iconUnmuted.hidden = mutedDisplay;
    iconMuted.hidden = !mutedDisplay;
    muteBtn.setAttribute('aria-label', localMuted ? 'Unmute local audio' : 'Mute local audio');

    if (fsIconUnmuted && fsIconMuted && fsMuteText && fsMuteBtn) {
      fsIconUnmuted.hidden = mutedDisplay;
      fsIconMuted.hidden = !mutedDisplay;
      fsMuteText.textContent = localMuted ? 'Unmute' : 'Mute';
      fsMuteBtn.setAttribute('aria-label', localMuted ? 'Unmute local audio' : 'Mute local audio');
    }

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

  if (fsMuteBtn) {
    fsMuteBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      localMuted = !localMuted;
      applyLocalAudioSettings();
      bumpFsBarActivity();
    });
  }

  if (fsPlayPauseBtn) {
    fsPlayPauseBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      togglePlayPauseCommand();
      bumpFsBarActivity();
    });
  }

  volumeSlider.addEventListener('input', () => {
    localVolume = Number(volumeSlider.value);
    if (localVolume > 0 && localMuted) {
      localMuted = false;
    }
    applyLocalAudioSettings();
  });

  // ==================== DUAL-LAYER FULLSCREEN (NATIVE + CSS FALLBACK) ====================
  function getNativeFullscreenEl() {
    return document.fullscreenElement || document.webkitFullscreenElement || null;
  }

  function isStageFullscreen() {
    return Boolean(getNativeFullscreenEl() === videoStage || isPseudoFullscreen);
  }

  function bumpFsBarActivity() {
    if (!isStageFullscreen()) return;
    videoStage.classList.remove('is-fs-idle');
    clearTimeout(fsIdleTimer);
    fsIdleTimer = setTimeout(() => {
      if (isStageFullscreen()) {
        videoStage.classList.add('is-fs-idle');
      }
    }, 3000);
  }

  function syncFullscreenUI() {
    const active = isStageFullscreen();
    document.body.classList.toggle('wt-fullscreen-active', active);
    document.body.classList.toggle('wt-pseudo-fullscreen', isPseudoFullscreen);
    videoStage.classList.toggle('is-pseudo-fullscreen', isPseudoFullscreen);
    fullscreenBtn.setAttribute('aria-label', active ? 'Exit fullscreen' : 'Toggle fullscreen');
    fullscreenBtn.setAttribute('aria-pressed', String(active));

    if (active) {
      updatePlayButtonVisual(syncedState.isPlaying);
      bumpFsBarActivity();
    } else {
      clearTimeout(fsIdleTimer);
      videoStage.classList.remove('is-fs-idle');
      if (window.screen?.orientation?.unlock) {
        try {
          window.screen.orientation.unlock();
        } catch {
          // Ignore unlock errors
        }
      }
    }
  }

  function enterPseudoFullscreen() {
    if (isPseudoFullscreen) return;
    savedScrollY = window.scrollY || 0;
    isPseudoFullscreen = true;
    syncFullscreenUI();
  }

  function exitPseudoFullscreen() {
    if (!isPseudoFullscreen) return;
    isPseudoFullscreen = false;
    syncFullscreenUI();
    window.scrollTo(0, savedScrollY);
  }

  function enterStageFullscreen() {
    fullscreenGuardUntil = Date.now() + 650;
    ignoreYtEventsUntil = Math.max(ignoreYtEventsUntil, fullscreenGuardUntil);

    const requestFn = videoStage.requestFullscreen || videoStage.webkitRequestFullscreen;
    const nativeAllowed = Boolean(
      (document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
        typeof requestFn === 'function'
    );

    if (nativeAllowed) {
      try {
        const result = requestFn.call(videoStage);
        if (result && typeof result.then === 'function') {
          result
            .then(() => {
              if (window.screen?.orientation?.lock) {
                window.screen.orientation.lock('landscape').catch(() => {});
              }
              syncFullscreenUI();
            })
            .catch(() => {
              enterPseudoFullscreen();
            });
          return;
        }
        syncFullscreenUI();
        return;
      } catch {
        enterPseudoFullscreen();
        return;
      }
    }

    enterPseudoFullscreen();
  }

  function exitStageFullscreen() {
    fullscreenGuardUntil = Date.now() + 650;
    ignoreYtEventsUntil = Math.max(ignoreYtEventsUntil, fullscreenGuardUntil);

    const nativeEl = getNativeFullscreenEl();
    if (nativeEl) {
      const exitFn = document.exitFullscreen || document.webkitExitFullscreen;
      if (typeof exitFn === 'function') {
        try {
          const result = exitFn.call(document);
          if (result && typeof result.catch === 'function') {
            result.catch(() => {});
          }
        } catch {
          // Ignore
        }
      }
    }
    if (isPseudoFullscreen) {
      exitPseudoFullscreen();
    } else {
      syncFullscreenUI();
    }
  }

  function toggleStageFullscreen(e) {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    if (isStageFullscreen()) {
      exitStageFullscreen();
    } else {
      enterStageFullscreen();
    }
  }

  fullscreenBtn.addEventListener('click', toggleStageFullscreen);
  if (fsExitBtn) {
    fsExitBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      exitStageFullscreen();
    });
  }

  // Tapping Viewer shield or stage surface reveals floating fullscreen controls
  viewerShield.addEventListener('click', (e) => {
    if (isStageFullscreen()) {
      e.preventDefault();
      e.stopPropagation();
      bumpFsBarActivity();
    }
  });
  videoStage.addEventListener('pointermove', () => {
    if (isStageFullscreen()) bumpFsBarActivity();
  });
  videoStage.addEventListener('pointerdown', () => {
    if (isStageFullscreen()) bumpFsBarActivity();
  });
  if (stageFsBar) {
    stageFsBar.addEventListener('pointerdown', (e) => e.stopPropagation());
  }

  document.addEventListener('fullscreenchange', () => {
    fullscreenGuardUntil = Date.now() + 650;
    ignoreYtEventsUntil = Math.max(ignoreYtEventsUntil, fullscreenGuardUntil);
    syncFullscreenUI();
  });
  document.addEventListener('webkitfullscreenchange', () => {
    fullscreenGuardUntil = Date.now() + 650;
    ignoreYtEventsUntil = Math.max(ignoreYtEventsUntil, fullscreenGuardUntil);
    syncFullscreenUI();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isPseudoFullscreen) {
      exitPseudoFullscreen();
    }
  });

  // Soft-keyboard-safe chat inset via visualViewport
  function updateKeyboardInset() {
    if (!window.visualViewport) return;
    const vv = window.visualViewport;
    const inset = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
    document.documentElement.style.setProperty('--kb-inset', `${inset}px`);
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', updateKeyboardInset);
    window.visualViewport.addEventListener('scroll', updateKeyboardInset);
  }

  // Manual Resync pill click
  syncStatusPill.addEventListener('click', () => {
    if (!currentRoomCode || isScreenShareActive()) return;
    flashDriftIndicator();
    socket.emit('requestSync', null, (res) => {
      if (res && res.ok && res.state) {
        if (res.mediaState) {
          mediaState = res.mediaState;
          updateVoiceAndStageModeUI();
          renderParticipants();
        }
        applyServerPlaybackState(res.state, { forceSeek: true });
      }
    });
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

  // Re-sync auth token & playback automatically if Socket.io reconnects after brief network blip
  socket.on('connect', () => {
    if (authSession?.access_token) {
      socket.emit('auth-sync', { accessToken: authSession.access_token });
    }
    if (currentRoomCode) {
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
    updatePlayButtonVisual(syncedState.isPlaying);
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

  // Initialize browser Supabase client (PKCE) and restore any saved session on boot
  initBrowserSupabaseAndSession();
})();
