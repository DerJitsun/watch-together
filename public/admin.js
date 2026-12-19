/* global supabase */

(() => {
  const AUTH_STORAGE_KEY = 'watchtogether_auth_session';

  let authSession = readStoredSession();
  let supabaseBrowser = null;
  let publicConfig = { configured: false, supabaseUrl: '', supabasePublishableKey: '' };

  // DOM refs
  const adminAlert = document.getElementById('admin-alert');
  const adminUserChip = document.getElementById('admin-user-chip');
  const adminUserName = document.getElementById('admin-user-name');
  const adminRefreshBtn = document.getElementById('admin-refresh-btn');
  const adminLogoutBtn = document.getElementById('admin-logout-btn');

  const loadingCard = document.getElementById('admin-loading-card');
  const loginCard = document.getElementById('admin-login-card');
  const deniedCard = document.getElementById('admin-denied-card');
  const dashboardEl = document.getElementById('admin-dashboard');
  const adminGoogleBtn = document.getElementById('admin-google-btn');
  const updatedAtEl = document.getElementById('admin-updated-at');

  const statTotalUsers = document.getElementById('stat-total-users');
  const statSignups24h = document.getElementById('stat-signups-24h');
  const statSignups7d = document.getElementById('stat-signups-7d');
  const statGoogleSignups = document.getElementById('stat-google-signups');
  const statEmailSignups = document.getElementById('stat-email-signups');
  const statEmailConfirmNote = document.getElementById('stat-email-confirm-note');
  const providerBreakdownNote = document.getElementById('provider-breakdown-note');
  const statSavedRooms = document.getElementById('stat-saved-rooms');
  const statLiveRooms = document.getElementById('stat-live-rooms');
  const statLiveViewers = document.getElementById('stat-live-viewers');
  const statLiveVoice = document.getElementById('stat-live-voice');
  const statOpenReports = document.getElementById('stat-open-reports');
  const statTotalBans = document.getElementById('stat-total-bans');

  const recentUsersEmpty = document.getElementById('recent-users-empty');
  const recentUsersBody = document.getElementById('recent-users-body');
  const liveRoomsEmpty = document.getElementById('live-rooms-empty');
  const liveRoomsBody = document.getElementById('live-rooms-body');
  const recentReportsEmpty = document.getElementById('recent-reports-empty');
  const recentReportsBody = document.getElementById('recent-reports-body');

  function readStoredSession() {
    try {
      const raw = localStorage.getItem(AUTH_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.access_token === 'string') {
        return parsed;
      }
    } catch {
      // Ignore malformed entry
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
      // Ignore storage errors
    }
  }

  function showAlert(message, isError = true) {
    if (!message) {
      adminAlert.hidden = true;
      adminAlert.textContent = '';
      return;
    }
    adminAlert.hidden = false;
    adminAlert.textContent = message;
    adminAlert.style.backgroundColor = isError ? 'var(--red-50)' : 'var(--blue-50)';
    adminAlert.style.borderColor = isError ? 'var(--red-200)' : 'var(--blue-200)';
    adminAlert.style.color = isError ? 'var(--red-600)' : 'var(--blue-700)';
  }

  function showView(viewName) {
    loadingCard.hidden = viewName !== 'loading';
    loginCard.hidden = viewName !== 'login';
    deniedCard.hidden = viewName !== 'denied';
    dashboardEl.hidden = viewName !== 'dashboard';

    const signedIn = viewName === 'denied' || viewName === 'dashboard';
    adminLogoutBtn.hidden = !signedIn;
    adminUserChip.hidden = viewName !== 'dashboard';
    adminRefreshBtn.hidden = viewName !== 'dashboard';
  }

  function cleanOAuthParams() {
    try {
      const cleaned = new URL(window.location.href);
      for (const key of ['code', 'state', 'error', 'error_code', 'error_description']) {
        cleaned.searchParams.delete(key);
      }
      if (cleaned.hash && /access_token|error=|refresh_token/i.test(cleaned.hash)) {
        cleaned.hash = '';
      }
      window.history.replaceState({}, '', cleaned.pathname + cleaned.search + cleaned.hash);
    } catch {
      // Ignore history API errors
    }
  }

  function formatDateTime(isoString) {
    if (!isoString) return '—';
    try {
      return new Date(isoString).toLocaleString([], {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });
    } catch {
      return '—';
    }
  }

  function createTextCell(text, className = '') {
    const td = document.createElement('td');
    if (className) td.className = className;
    td.textContent = text;
    return td;
  }

  function createBadgeCell(text, className) {
    const td = document.createElement('td');
    const span = document.createElement('span');
    span.className = className;
    span.textContent = text;
    td.append(span);
    return td;
  }

  function renderStats(data) {
    const c = data.counts || {};
    const pc = data.providerCounts || {};
    statTotalUsers.textContent = String(c.totalUsers ?? 0);
    statSignups24h.textContent = String(c.signupsLast24h ?? 0);
    statSignups7d.textContent = String(c.signupsLast7d ?? 0);
    statGoogleSignups.textContent = String(pc.googleTotal ?? 0);
    statEmailSignups.textContent = String(pc.emailTotal ?? 0);
    if (statEmailConfirmNote) {
      statEmailConfirmNote.textContent = `${pc.emailConfirmed ?? 0} confirmed · ${pc.emailUnconfirmed ?? 0} unconfirmed`;
    }
    statSavedRooms.textContent = String(c.totalSavedRooms ?? 0);
    statLiveRooms.textContent = String(c.liveRooms ?? 0);
    statLiveViewers.textContent = String(c.liveParticipants ?? 0);
    statLiveVoice.textContent = String(c.liveVoiceUsers ?? 0);
    statOpenReports.textContent = String(c.openReports ?? 0);
    statTotalBans.textContent = String(c.totalBans ?? 0);

    const parts = [];
    parts.push(`${pc.googleOnly ?? 0} Google only`);
    parts.push(`${pc.emailOnly ?? 0} Email only`);
    if (Number(pc.both || 0) > 0) parts.push(`${pc.both} both`);
    if (Number(pc.other || 0) > 0) parts.push(`${pc.other} other`);
    providerBreakdownNote.textContent = parts.join(' · ');

    updatedAtEl.textContent = `Last updated: ${formatDateTime(data.generatedAt)}`;

    // Users & Hosting Access (XSS-safe textContent only)
    const users = Array.isArray(data.recentUsers) ? data.recentUsers : [];
    recentUsersEmpty.hidden = users.length > 0;
    const userRows = users.map((u) => {
      const tr = document.createElement('tr');
      const providerText = u.provider || 'Other';
      const providerClass =
        providerText === 'Google'
          ? 'mic-badge mic-badge-active'
          : providerText === 'Email'
            ? 'guest-badge'
            : 'plan-badge plan-free';
      const roleClass = u.is_admin ? 'plan-badge plan-host_pro' : 'guest-badge';
      const planClass = u.plan === 'host_pro' ? 'plan-badge plan-host_pro' : 'plan-badge plan-free';
      const statusText = u.is_banned ? 'Banned' : 'Active';
      const statusClass = u.is_banned ? 'mic-badge mic-badge-host-muted' : 'guest-open-tag';
      const hostLabel = u.is_admin ? 'Always' : u.can_host ? 'Allowed' : 'No Host';
      const hostClass = u.is_admin
        ? 'plan-badge plan-host_pro'
        : u.can_host
          ? 'guest-open-tag'
          : 'mic-badge mic-badge-host-muted';

      const actionTd = document.createElement('td');
      if (u.is_admin) {
        const span = document.createElement('span');
        span.className = 'mode-subtle-note';
        span.textContent = 'Admin';
        actionTd.append(span);
      } else {
        const btn = document.createElement('button');
        btn.type = 'button';
        const willGrant = !u.can_host;
        btn.className = willGrant ? 'btn btn-primary btn-xs' : 'btn btn-danger-outline btn-xs';
        btn.textContent = willGrant ? 'Grant Host' : 'Revoke Host';
        btn.addEventListener('click', () => {
          toggleUserHostingAccess(u.id, u.display_name || u.email || 'user', willGrant, btn);
        });
        actionTd.append(btn);
      }

      tr.append(
        createTextCell(u.display_name || 'Member', 'admin-cell-strong'),
        createTextCell(u.email || '—', 'admin-cell-email'),
        createBadgeCell(providerText, providerClass),
        createBadgeCell(u.is_admin ? 'admin' : u.role || 'user', roleClass),
        createBadgeCell(u.plan === 'host_pro' ? 'Host Pro' : 'Free', planClass),
        createBadgeCell(statusText, statusClass),
        createBadgeCell(hostLabel, hostClass),
        createTextCell(formatDateTime(u.created_at)),
        actionTd
      );
      return tr;
    });
    recentUsersBody.replaceChildren(...userRows);

    // Live rooms (XSS-safe textContent only)
    const liveRooms = Array.isArray(data.liveRoomsList) ? data.liveRoomsList : [];
    liveRoomsEmpty.hidden = liveRooms.length > 0;
    const roomRows = liveRooms.map((r) => {
      const tr = document.createElement('tr');
      tr.append(
        createBadgeCell(r.code || '------', 'saved-room-code'),
        createTextCell(r.title || 'Watch Party', 'admin-cell-strong'),
        createTextCell(String(r.participantCount ?? 0)),
        createTextCell(String(r.voiceCount ?? 0)),
        createTextCell(r.hasScreenShare ? 'Active' : '—')
      );
      return tr;
    });
    liveRoomsBody.replaceChildren(...roomRows);

    // Recent reports (XSS-safe textContent only)
    const reports = Array.isArray(data.recentReports) ? data.recentReports : [];
    recentReportsEmpty.hidden = reports.length > 0;
    const reportRows = reports.map((rep) => {
      const tr = document.createElement('tr');
      const statusClass =
        rep.status === 'open' ? 'mic-badge mic-badge-host-muted' : 'guest-badge';
      tr.append(
        createBadgeCell(rep.room_code || '------', 'saved-room-code'),
        createTextCell(rep.reported_display_name || 'General room'),
        createTextCell(rep.reason || '—', 'admin-cell-wrap'),
        createBadgeCell(rep.status || 'open', statusClass),
        createTextCell(formatDateTime(rep.created_at))
      );
      return tr;
    });
    recentReportsBody.replaceChildren(...reportRows);
  }

  async function tryRefreshSession() {
    if (!authSession?.refresh_token) return false;
    try {
      const res = await fetch('/api/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: authSession.refresh_token })
      });
      if (!res.ok) return false;
      const data = await res.json();
      if (data?.session?.access_token) {
        writeStoredSession(data.session);
        return true;
      }
    } catch {
      // Ignore
    }
    return false;
  }

  async function authorizedRequest(url, options = {}) {
    if (!authSession?.access_token) {
      return { status: 401, data: {} };
    }
    const buildHeaders = () => ({
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
      Authorization: `Bearer ${authSession.access_token}`
    });
    let res = await fetch(url, { ...options, headers: buildHeaders(), cache: 'no-store' });
    if (res.status === 401 && authSession?.refresh_token) {
      const refreshed = await tryRefreshSession();
      if (refreshed) {
        res = await fetch(url, { ...options, headers: buildHeaders(), cache: 'no-store' });
      }
    }
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  }

  async function toggleUserHostingAccess(userId, label, nextCanHost, buttonEl) {
    if (!userId) return;
    buttonEl.disabled = true;
    showAlert('');
    try {
      const res = await authorizedRequest(
        `/api/admin/users/${encodeURIComponent(userId)}/hosting`,
        {
          method: 'PATCH',
          body: JSON.stringify({ canHost: Boolean(nextCanHost) })
        }
      );
      if (res.status !== 200 || !res.data?.ok) {
        showAlert(res.data?.error || 'Could not update hosting access.', true);
        buttonEl.disabled = false;
        return;
      }
      await loadAdminDashboard();
      showAlert(
        nextCanHost
          ? `Hosting access granted for ${label}.`
          : `Hosting access revoked for ${label}.`,
        false
      );
    } catch {
      showAlert('Network error updating hosting access.', true);
      buttonEl.disabled = false;
    }
  }

  async function loadAdminDashboard() {
    showAlert('');
    if (!authSession?.access_token) {
      showView('login');
      return;
    }

    adminRefreshBtn.disabled = true;
    try {
      const meRes = await authorizedRequest('/api/auth/me');
      if (meRes.status === 503) {
        showAlert('Account features are not configured on this server yet.', true);
        showView('login');
        return;
      }
      if (meRes.status !== 200 || !meRes.data?.profile) {
        writeStoredSession(null);
        showView('login');
        return;
      }

      adminUserName.textContent = meRes.data.profile.display_name || 'Admin';

      const statsRes = await authorizedRequest('/api/admin/stats');
      if (statsRes.status === 403) {
        showView('denied');
        return;
      }
      if (statsRes.status === 401) {
        writeStoredSession(null);
        showView('login');
        return;
      }
      if (statsRes.status !== 200 || !statsRes.data?.ok) {
        showAlert(statsRes.data?.error || 'Could not load admin stats.', true);
        showView('dashboard');
        return;
      }

      renderStats(statsRes.data);
      showView('dashboard');
    } catch {
      showAlert('Network error loading admin stats.', true);
      showView('loading');
    } finally {
      adminRefreshBtn.disabled = false;
    }
  }

  adminRefreshBtn.addEventListener('click', loadAdminDashboard);

  adminLogoutBtn.addEventListener('click', async () => {
    const token = authSession?.access_token || '';
    if (supabaseBrowser) {
      try {
        await supabaseBrowser.auth.signOut({ scope: 'local' });
      } catch {
        // Continue clearing local session
      }
    }
    writeStoredSession(null);
    if (token) {
      fetch('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` }
      }).catch(() => {});
    }
    showAlert('');
    showView('login');
  });

  adminGoogleBtn.addEventListener('click', async () => {
    showAlert('');
    if (!supabaseBrowser) {
      showAlert(
        publicConfig.configured
          ? 'Google Sign-In failed to initialize. Refresh and try again.'
          : 'Account features are not configured on this server yet.',
        true
      );
      return;
    }

    adminGoogleBtn.disabled = true;
    try {
      const redirectTo = window.location.origin + '/admin.html';
      const { error } = await supabaseBrowser.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo }
      });
      if (error) {
        showAlert(error.message || 'Could not start Google Sign-In.', true);
        adminGoogleBtn.disabled = false;
      }
    } catch {
      showAlert('Unable to start Google Sign-In.', true);
      adminGoogleBtn.disabled = false;
    }
  });

  async function init() {
    showView('loading');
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

      // Register listener before getSession() so returning PKCE ?code= exchanges do not race
      supabaseBrowser.auth.onAuthStateChange((event, nextSession) => {
        if (nextSession?.access_token && (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED')) {
          writeStoredSession({
            access_token: nextSession.access_token,
            refresh_token: nextSession.refresh_token,
            expires_at: nextSession.expires_at,
            expires_in: nextSession.expires_in
          });
          cleanOAuthParams();
          if (event === 'SIGNED_IN') {
            loadAdminDashboard();
          }
        } else if (event === 'SIGNED_OUT') {
          writeStoredSession(null);
          showView('login');
        }
      });

      try {
        const { data, error } = await supabaseBrowser.auth.getSession();
        if (error) {
          cleanOAuthParams();
          showAlert(`Sign-in failed: ${error.message}`, true);
        } else if (data?.session?.access_token) {
          writeStoredSession({
            access_token: data.session.access_token,
            refresh_token: data.session.refresh_token,
            expires_at: data.session.expires_at,
            expires_in: data.session.expires_in
          });
          cleanOAuthParams();
        }
      } catch {
        // Ignore
      }
    }

    await loadAdminDashboard();
  }

  init();
})();
