require('dotenv').config({ quiet: true });

const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const {
  isSupabaseConfigured,
  supabaseAuth,
  supabaseAdmin,
  createStatelessAuthClient
} = require('./db');

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '16kb' }));

// Baseline HTTP security headers
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  next();
});

const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const HOST = '0.0.0.0';
const MAX_ROOM_SIZE = 12;
const ALLOWED_SPEEDS = [0.5, 1, 1.25, 1.5, 2];
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ALLOWED_RTC_CHANNELS = ['voice', 'screen'];
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

if (!isSupabaseConfigured) {
  console.warn(
    '[WatchTogether] Warning: SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, or SUPABASE_SECRET_KEY is not set. ' +
      'Server started in guest-only in-memory mode (account/DB endpoints return HTTP 503).'
  );
}

// In-memory real-time room state (fast sync; guests never touch Supabase):
// rooms: roomCode -> {
//   code,
//   title,
//   ownerId,
//   isSaved,
//   hostId,
//   participants: Map<socketId, { id, userId, isGuest, plan, name, role }>,
//   state: { videoType, videoUrl, isPlaying, timestamp, playbackRate, lastUpdatedAt },
//   voiceUsers: Map<socketId, { muted: boolean, hostMuted: boolean }>,
//   screenSharerId: string | null
// }
// socketToRoom: socketId -> roomCode
const rooms = new Map();
const socketToRoom = new Map();

// ==================== LIGHTWEIGHT IN-MEMORY RATE LIMITER ====================
const rateBuckets = new Map();

setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of rateBuckets.entries()) {
    if (now >= entry.resetAt) {
      rateBuckets.delete(key);
    }
  }
}, 60_000);

function checkRateLimit(bucketKey, windowMs, maxRequests) {
  const now = Date.now();
  const existing = rateBuckets.get(bucketKey);
  if (!existing || now >= existing.resetAt) {
    rateBuckets.set(bucketKey, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (existing.count >= maxRequests) {
    return false;
  }
  existing.count += 1;
  return true;
}

function createExpressRateLimiter({ prefix, windowMs, maxRequests, message }) {
  return (req, res, next) => {
    const actorKey = req.profile?.id || req.ip || 'unknown';
    const allowed = checkRateLimit(`${prefix}:${actorKey}`, windowMs, maxRequests);
    if (!allowed) {
      res.status(429).json({
        error: message || 'Too many requests. Please wait a moment and try again.'
      });
      return;
    }
    next();
  };
}

const authRateLimiter = createExpressRateLimiter({
  prefix: 'auth',
  windowMs: 60_000,
  maxRequests: 15,
  message: 'Too many authentication attempts. Please wait a minute and try again.'
});

const reportRateLimiter = createExpressRateLimiter({
  prefix: 'report',
  windowMs: 5 * 60_000,
  maxRequests: 5,
  message: 'Report limit reached. Please wait a few minutes before submitting another report.'
});

const adminRateLimiter = createExpressRateLimiter({
  prefix: 'admin',
  windowMs: 60_000,
  maxRequests: 30,
  message: 'Too many admin dashboard refreshes. Please wait a moment.'
});

function getSocketIp(socket) {
  const xff = socket?.handshake?.headers?.['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim();
  }
  return socket?.handshake?.address || socket?.id || 'unknown';
}

// ==================== SANITIZATION & VALIDATION HELPERS ====================
function stripControlChars(str) {
  return String(str || '').replace(/[\u0000-\u001F\u007F]/g, '').trim();
}

function sanitizeName(rawName, fallback = 'Guest') {
  const cleaned = stripControlChars(rawName).slice(0, 24);
  return cleaned || fallback;
}

function sanitizeRoomTitle(rawTitle, fallback = 'Watch Party') {
  const cleaned = stripControlChars(rawTitle).slice(0, 60);
  return cleaned || fallback;
}

function validateHttpUrl(rawUrl) {
  const cleaned = stripControlChars(rawUrl);
  if (!cleaned) return { ok: true, url: '' };
  if (cleaned.length > 500) {
    return { ok: false, error: 'Video URL must be 500 characters or fewer.' };
  }
  let parsed;
  try {
    parsed = new URL(cleaned);
  } catch {
    return { ok: false, error: 'Please enter a valid http:// or https:// URL.' };
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return { ok: false, error: 'Video URL must start with http:// or https://.' };
  }
  return { ok: true, url: cleaned };
}

function classifyVideoUrl(url) {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    const isYt =
      host === 'youtu.be' ||
      host === 'youtube.com' ||
      host === 'm.youtube.com' ||
      host === 'music.youtube.com' ||
      host === 'youtube-nocookie.com';
    return {
      videoType: isYt ? 'youtube' : 'html5',
      videoUrl: url
    };
  } catch {
    return null;
  }
}

function serializeSession(session) {
  if (!session) return null;
  return {
    access_token: session.access_token,
    refresh_token: session.refresh_token,
    expires_at: session.expires_at,
    expires_in: session.expires_in
  };
}

// ==================== SUPABASE AUTH & BAN VERIFICATION ====================
async function checkUserBanStatus(userId, roomCode = null) {
  if (!isSupabaseConfigured || !supabaseAdmin || !userId) {
    return { isGloballyBanned: false, isRoomBanned: false };
  }

  const { data: banRows, error } = await supabaseAdmin
    .from('bans')
    .select('room_code, expires_at')
    .eq('user_id', userId);

  if (error || !Array.isArray(banRows)) {
    return { isGloballyBanned: false, isRoomBanned: false };
  }

  const now = Date.now();
  const activeBans = banRows.filter(
    (b) => !b.expires_at || new Date(b.expires_at).getTime() > now
  );

  const isGloballyBanned = activeBans.some((b) => b.room_code === null);
  const isRoomBanned = roomCode
    ? activeBans.some((b) => b.room_code === roomCode)
    : false;

  return { isGloballyBanned, isRoomBanned };
}

async function ensureAndLoadProfile(authUser) {
  if (!isSupabaseConfigured || !supabaseAdmin || !authUser?.id) return null;

  const { data: existing } = await supabaseAdmin
    .from('profiles')
    .select('id, display_name, role, plan, is_banned, created_at')
    .eq('id', authUser.id)
    .maybeSingle();

  if (existing) {
    return existing;
  }

  // Fallback if auth user existed before schema trigger was applied (OAuth-safe order)
  const meta = authUser.user_metadata || {};
  const fallbackName = sanitizeName(
    meta.display_name ||
      meta.full_name ||
      meta.name ||
      authUser.email?.split('@')[0],
    'Host'
  );

  const { data: inserted } = await supabaseAdmin
    .from('profiles')
    .upsert(
      {
        id: authUser.id,
        display_name: fallbackName,
        role: 'user',
        plan: 'free',
        is_banned: false
      },
      { onConflict: 'id' }
    )
    .select('id, display_name, role, plan, is_banned, created_at')
    .single();

  return inserted || {
    id: authUser.id,
    display_name: fallbackName,
    role: 'user',
    plan: 'free',
    is_banned: false
  };
}

async function verifyTokenAndLoadAccount(accessToken) {
  if (!isSupabaseConfigured || !supabaseAdmin || !accessToken) return null;

  const { data, error } = await supabaseAdmin.auth.getUser(accessToken);
  if (error || !data?.user) return null;

  const profile = await ensureAndLoadProfile(data.user);
  if (!profile) return null;

  const { isGloballyBanned: hasGlobalBanRow } = await checkUserBanStatus(profile.id);
  const isGloballyBanned = Boolean(profile.is_banned || hasGlobalBanRow);

  return {
    user: data.user,
    profile,
    isGloballyBanned
  };
}

function extractBearerToken(req) {
  const header = String(req.headers.authorization || '');
  if (!header.toLowerCase().startsWith('bearer ')) return '';
  return header.slice(7).trim();
}

function requireSupabase(req, res, next) {
  if (!isSupabaseConfigured || !supabaseAuth || !supabaseAdmin) {
    res.status(503).json({ error: 'Account features are not configured yet' });
    return;
  }
  next();
}

async function requireAuth(req, res, next) {
  if (!isSupabaseConfigured || !supabaseAdmin) {
    res.status(503).json({ error: 'Account features are not configured yet' });
    return;
  }

  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required. Please log in.' });
    return;
  }

  try {
    const verified = await verifyTokenAndLoadAccount(token);
    if (!verified) {
      res.status(401).json({ error: 'Invalid or expired session. Please log in again.' });
      return;
    }

    req.accessToken = token;
    req.authUser = verified.user;
    req.profile = verified.profile;
    req.isGloballyBanned = verified.isGloballyBanned;
    next();
  } catch {
    res.status(500).json({ error: 'Unable to verify authentication session.' });
  }
}

function isAdminUser(authUser) {
  return Boolean(authUser?.app_metadata?.role === 'admin');
}

/**
 * Opt-in (default-deny) hosting permission checked strictly from server-verified
 * authUser.app_metadata (never profile.role or user_metadata):
 *   - Admins (app_metadata.role === 'admin') can always host.
 *   - Regular users can host ONLY when app_metadata.can_host === true.
 */
function canUserHost(authUser) {
  return Boolean(isAdminUser(authUser) || authUser?.app_metadata?.can_host === true);
}

function getAuthProviderInfo(authUser) {
  const meta = authUser?.app_metadata || {};
  const list = Array.isArray(meta.providers)
    ? meta.providers.map((p) => String(p || '').toLowerCase())
    : [];
  const primary = String(meta.provider || '').toLowerCase();

  const hasGoogle = list.includes('google') || primary === 'google';
  const hasEmail = list.includes('email') || primary === 'email';

  let label = 'Other';
  if (hasGoogle && hasEmail) label = 'Google + Email';
  else if (hasGoogle) label = 'Google';
  else if (hasEmail) label = 'Email';

  return { hasGoogle, hasEmail, label };
}

async function listAllAuthUsers() {
  const users = [];
  const perPage = 100;
  const maxPages = 20; // Safety cap: up to 2,000 users in a single dashboard snapshot

  for (let page = 1; page <= maxPages; page += 1) {
    const { data, error } = await supabaseAdmin.auth.admin.listUsers({
      page,
      perPage
    });
    if (error || !data || !Array.isArray(data.users)) {
      break;
    }
    users.push(...data.users);
    if (data.users.length < perPage) {
      break;
    }
  }
  return users;
}

function requireAdmin(req, res, next) {
  if (req.isGloballyBanned) {
    res.status(403).json({ error: 'Account is suspended.' });
    return;
  }
  if (!isAdminUser(req.authUser)) {
    res.status(403).json({ error: 'Admin access required.' });
    return;
  }
  next();
}

// ==================== CORE HEALTH & WEBRTC ICE ROUTES ====================
app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok' });
});

app.get('/api/ice-servers', (_req, res) => {
  const iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];

  if (
    process.env.TURN_URL &&
    process.env.TURN_USERNAME &&
    process.env.TURN_CREDENTIAL
  ) {
    iceServers.push({
      urls: process.env.TURN_URL,
      username: process.env.TURN_USERNAME,
      credential: process.env.TURN_CREDENTIAL
    });
  }

  res.status(200).json({ iceServers });
});

app.get('/api/auth/status', (_req, res) => {
  res.status(200).json({ configured: isSupabaseConfigured });
});

// Public browser config ONLY — never expose SUPABASE_SECRET_KEY
app.get('/api/public-config', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    configured: isSupabaseConfigured,
    supabaseUrl: isSupabaseConfigured ? process.env.SUPABASE_URL || '' : '',
    supabasePublishableKey: isSupabaseConfigured
      ? process.env.SUPABASE_PUBLISHABLE_KEY || ''
      : ''
  });
});

// Serve the installed Supabase browser UMD bundle locally (avoids external CDN failure)
app.get('/vendor/supabase.js', (_req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.sendFile(
    path.join(__dirname, 'node_modules', '@supabase', 'supabase-js', 'dist', 'umd', 'supabase.js')
  );
});

// ==================== PHASE 3: AUTH REST ENDPOINTS ====================
app.post('/api/auth/signup', requireSupabase, authRateLimiter, async (req, res) => {
  const email = stripControlChars(req.body?.email).toLowerCase();
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const rawDisplayName = stripControlChars(req.body?.displayName);

  if (!email || email.length > 160 || !EMAIL_REGEX.test(email)) {
    res.status(400).json({ error: 'Please enter a valid email address.' });
    return;
  }
  if (rawDisplayName.length < 1 || rawDisplayName.length > 24) {
    res.status(400).json({ error: 'Display name must be between 1 and 24 characters.' });
    return;
  }
  if (password.length < 6 || password.length > 128) {
    res.status(400).json({ error: 'Password must be at least 6 characters long.' });
    return;
  }

  try {
    const authClient = createStatelessAuthClient();
    const { data, error } = await authClient.auth.signUp({
      email,
      password,
      options: {
        data: { display_name: rawDisplayName }
      }
    });

    if (error) {
      const lowerMsg = String(error.message || '').toLowerCase();
      if (error.status === 429 || lowerMsg.includes('rate limit')) {
        res.status(429).json({
          error:
            'Supabase email rate limit reached. Please wait a minute before signing up again, or disable Confirm Email in Supabase Auth settings for development.'
        });
        return;
      }
      res.status(400).json({ error: error.message || 'Unable to sign up.' });
      return;
    }

    if (data?.session && data?.user) {
      const profile = await ensureAndLoadProfile(data.user);
      res.status(201).json({
        ok: true,
        confirmationRequired: false,
        session: serializeSession(data.session),
        profile
      });
      return;
    }

    res.status(200).json({
      ok: true,
      confirmationRequired: true,
      message: 'Account created! Please check your email inbox to confirm your account before logging in.'
    });
  } catch {
    res.status(500).json({ error: 'Unexpected error during sign-up.' });
  }
});

app.post('/api/auth/login', requireSupabase, authRateLimiter, async (req, res) => {
  const email = stripControlChars(req.body?.email).toLowerCase();
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  if (!email || !password) {
    res.status(400).json({ error: 'Email and password are required.' });
    return;
  }

  try {
    const authClient = createStatelessAuthClient();
    const { data, error } = await authClient.auth.signInWithPassword({
      email,
      password
    });

    if (error || !data?.session || !data?.user) {
      res.status(401).json({ error: error?.message || 'Invalid email or password.' });
      return;
    }

    const profile = await ensureAndLoadProfile(data.user);
    const { isGloballyBanned: hasGlobalBanRow } = await checkUserBanStatus(data.user.id);

    if (profile?.is_banned || hasGlobalBanRow) {
      res.status(403).json({
        error: 'This account has been suspended and cannot sign in.'
      });
      return;
    }

    res.status(200).json({
      ok: true,
      session: serializeSession(data.session),
      profile
    });
  } catch {
    res.status(500).json({ error: 'Unexpected error during login.' });
  }
});

app.post('/api/auth/refresh', requireSupabase, authRateLimiter, async (req, res) => {
  const refreshToken = stripControlChars(req.body?.refresh_token);
  if (!refreshToken) {
    res.status(400).json({ error: 'Missing refresh_token.' });
    return;
  }

  try {
    const authClient = createStatelessAuthClient();
    const { data, error } = await authClient.auth.refreshSession({
      refresh_token: refreshToken
    });

    if (error || !data?.session || !data?.user) {
      res.status(401).json({ error: 'Session expired. Please log in again.' });
      return;
    }

    const profile = await ensureAndLoadProfile(data.user);
    const { isGloballyBanned: hasGlobalBanRow } = await checkUserBanStatus(data.user.id);

    if (profile?.is_banned || hasGlobalBanRow) {
      res.status(403).json({ error: 'This account has been suspended.' });
      return;
    }

    res.status(200).json({
      ok: true,
      session: serializeSession(data.session),
      profile
    });
  } catch {
    res.status(500).json({ error: 'Unable to refresh session.' });
  }
});

app.post('/api/auth/logout', async (req, res) => {
  const token = extractBearerToken(req) || stripControlChars(req.body?.access_token);
  if (token && isSupabaseConfigured && supabaseAdmin) {
    try {
      await supabaseAdmin.auth.admin.signOut(token, 'local');
    } catch {
      // Best-effort token revocation
    }
  }
  res.status(200).json({ ok: true });
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  res.status(200).json({
    profile: req.profile,
    isGloballyBanned: req.isGloballyBanned,
    isAdmin: isAdminUser(req.authUser),
    canHost: canUserHost(req.authUser)
  });
});

// ==================== PHASE 3: SAVED ROOMS REST ENDPOINTS ====================
app.get('/api/rooms/mine', requireAuth, async (req, res) => {
  if (req.isGloballyBanned) {
    res.status(403).json({ error: 'Account is suspended.' });
    return;
  }

  try {
    const { data, error } = await supabaseAdmin
      .from('rooms')
      .select('code, title, default_video_url, is_private, last_active_at, created_at')
      .eq('owner_id', req.profile.id)
      .order('last_active_at', { ascending: false });

    if (error) {
      res.status(500).json({ error: 'Could not load saved rooms.' });
      return;
    }

    const enriched = (data || []).map((r) => {
      const liveRoom = rooms.get(r.code);
      return {
        ...r,
        isLive: Boolean(liveRoom),
        liveParticipantCount: liveRoom ? liveRoom.participants.size : 0
      };
    });

    res.status(200).json({ rooms: enriched });
  } catch {
    res.status(500).json({ error: 'Unexpected error loading saved rooms.' });
  }
});

app.patch('/api/rooms/:code', requireAuth, async (req, res) => {
  if (req.isGloballyBanned) {
    res.status(403).json({ error: 'Account is suspended.' });
    return;
  }

  if (!canUserHost(req.authUser)) {
    res.status(403).json({
      code: 'HOST_DISABLED',
      error: "Your account doesn't have hosting access yet."
    });
    return;
  }

  const code = stripControlChars(req.params.code).toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(code)) {
    res.status(400).json({ error: 'Invalid 6-character room code.' });
    return;
  }

  try {
    const { data: existing, error: fetchErr } = await supabaseAdmin
      .from('rooms')
      .select('code, owner_id, title, default_video_url, is_private')
      .eq('code', code)
      .maybeSingle();

    if (fetchErr || !existing) {
      res.status(404).json({ error: 'Saved room not found.' });
      return;
    }

    if (existing.owner_id !== req.profile.id) {
      res.status(403).json({ error: 'Only the room owner can update this saved room.' });
      return;
    }

    const updates = {};

    if (req.body?.title !== undefined) {
      const cleanTitle = stripControlChars(req.body.title);
      if (cleanTitle.length === 0 || cleanTitle.length > 60) {
        res.status(400).json({ error: 'Room title must be between 1 and 60 characters.' });
        return;
      }
      updates.title = cleanTitle;
    }

    if (req.body?.default_video_url !== undefined) {
      const urlCheck = validateHttpUrl(req.body.default_video_url);
      if (!urlCheck.ok) {
        res.status(400).json({ error: urlCheck.error });
        return;
      }
      updates.default_video_url = urlCheck.url;
    }

    if (req.body?.is_private !== undefined) {
      updates.is_private = Boolean(req.body.is_private);
    }

    const { data: updated, error: updateErr } = await supabaseAdmin
      .from('rooms')
      .update(updates)
      .eq('code', code)
      .eq('owner_id', req.profile.id)
      .select('code, title, default_video_url, is_private, last_active_at, created_at')
      .single();

    if (updateErr || !updated) {
      res.status(500).json({ error: 'Failed to update saved room.' });
      return;
    }

    // Keep live room title synced if currently active in memory
    const liveRoom = rooms.get(code);
    if (liveRoom && updates.title) {
      liveRoom.title = updates.title;
    }

    res.status(200).json({ ok: true, room: updated });
  } catch {
    res.status(500).json({ error: 'Unexpected error updating saved room.' });
  }
});

app.delete('/api/rooms/:code', requireAuth, async (req, res) => {
  const code = stripControlChars(req.params.code).toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(code)) {
    res.status(400).json({ error: 'Invalid 6-character room code.' });
    return;
  }

  try {
    const { data: existing } = await supabaseAdmin
      .from('rooms')
      .select('code, owner_id')
      .eq('code', code)
      .maybeSingle();

    if (!existing) {
      res.status(404).json({ error: 'Saved room not found.' });
      return;
    }

    if (existing.owner_id !== req.profile.id) {
      res.status(403).json({ error: 'Only the room owner can delete this saved room.' });
      return;
    }

    const { error: delErr } = await supabaseAdmin
      .from('rooms')
      .delete()
      .eq('code', code)
      .eq('owner_id', req.profile.id);

    if (delErr) {
      res.status(500).json({ error: 'Failed to delete saved room.' });
      return;
    }

    const liveRoom = rooms.get(code);
    if (liveRoom) {
      liveRoom.isSaved = false;
    }

    res.status(200).json({ ok: true });
  } catch {
    res.status(500).json({ error: 'Unexpected error deleting saved room.' });
  }
});

// ==================== PHASE 3: MODERATION REPORTS ENDPOINT ====================
app.post('/api/reports', requireAuth, reportRateLimiter, async (req, res) => {
  if (req.isGloballyBanned) {
    res.status(403).json({ error: 'Suspended accounts cannot submit reports.' });
    return;
  }

  const roomCode = stripControlChars(req.body?.roomCode).toUpperCase();
  const reason = stripControlChars(req.body?.reason);
  const rawReportedUserId = stripControlChars(req.body?.reportedUserId);
  const reportedDisplayName = stripControlChars(req.body?.reportedDisplayName).slice(0, 32);

  if (!/^[A-Z0-9]{6}$/.test(roomCode)) {
    res.status(400).json({ error: 'A valid 6-character room code is required.' });
    return;
  }

  if (reason.length < 3 || reason.length > 300) {
    res.status(400).json({ error: 'Report reason must be between 3 and 300 characters.' });
    return;
  }

  let reportedUserId = null;
  if (rawReportedUserId) {
    if (!UUID_REGEX.test(rawReportedUserId)) {
      res.status(400).json({ error: 'Invalid reportedUserId format.' });
      return;
    }
    if (rawReportedUserId === req.profile.id) {
      res.status(400).json({ error: 'You cannot submit a report against yourself.' });
      return;
    }
    reportedUserId = rawReportedUserId;
  }

  try {
    const { error } = await supabaseAdmin.from('reports').insert({
      reporter_id: req.profile.id,
      reported_user_id: reportedUserId,
      reported_display_name: reportedDisplayName,
      room_code: roomCode,
      reason,
      status: 'open'
    });

    if (error) {
      res.status(500).json({ error: 'Could not save report. Ensure supabase/schema.sql has been applied.' });
      return;
    }

    res.status(201).json({
      ok: true,
      message: 'Thank you — your report has been logged for moderation review.'
    });
  } catch {
    res.status(500).json({ error: 'Unexpected error submitting report.' });
  }
});

// ==================== READ-ONLY ADMIN STATS & HOSTING ACCESS API ====================
app.get('/api/admin/stats', requireAuth, requireAdmin, adminRateLimiter, async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');

  const nowMs = Date.now();
  const since24h = new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();
  const since7d = new Date(nowMs - 7 * 24 * 60 * 60 * 1000).toISOString();

  try {
    const [
      totalUsersRes,
      signups24hRes,
      signups7dRes,
      totalSavedRoomsRes,
      openReportsRes,
      totalBansRes,
      recentProfilesRes,
      recentReportsRes,
      allAuthUsers
    ] = await Promise.all([
      supabaseAdmin.from('profiles').select('*', { count: 'exact', head: true }),
      supabaseAdmin
        .from('profiles')
        .select('*', { count: 'exact', head: true })
        .gte('created_at', since24h),
      supabaseAdmin
        .from('profiles')
        .select('*', { count: 'exact', head: true })
        .gte('created_at', since7d),
      supabaseAdmin.from('rooms').select('*', { count: 'exact', head: true }),
      supabaseAdmin
        .from('reports')
        .select('*', { count: 'exact', head: true })
        .eq('status', 'open'),
      supabaseAdmin.from('bans').select('*', { count: 'exact', head: true }),
      supabaseAdmin
        .from('profiles')
        .select('id, display_name, role, plan, is_banned, created_at')
        .order('created_at', { ascending: false })
        .limit(50),
      supabaseAdmin
        .from('reports')
        .select('room_code, reported_display_name, reason, status, created_at')
        .order('created_at', { ascending: false })
        .limit(10),
      listAllAuthUsers()
    ]);

    const providerCounts = {
      emailOnly: 0,
      googleOnly: 0,
      both: 0,
      other: 0,
      emailTotal: 0,
      googleTotal: 0,
      emailConfirmed: 0,
      emailUnconfirmed: 0
    };
    const authById = new Map();

    for (const authUser of allAuthUsers) {
      authById.set(authUser.id, authUser);
      const info = getAuthProviderInfo(authUser);
      if (info.hasEmail) {
        providerCounts.emailTotal += 1;
        if (authUser.email_confirmed_at) {
          providerCounts.emailConfirmed += 1;
        } else {
          providerCounts.emailUnconfirmed += 1;
        }
      }
      if (info.hasGoogle) providerCounts.googleTotal += 1;

      if (info.hasEmail && info.hasGoogle) providerCounts.both += 1;
      else if (info.hasGoogle) providerCounts.googleOnly += 1;
      else if (info.hasEmail) providerCounts.emailOnly += 1;
      else providerCounts.other += 1;
    }

    const recentUsers = (Array.isArray(recentProfilesRes.data) ? recentProfilesRes.data : []).map(
      (profileRow) => {
        const authUser = authById.get(profileRow.id) || null;
        const providerInfo = getAuthProviderInfo(authUser);
        return {
          id: profileRow.id,
          display_name: profileRow.display_name,
          email: authUser?.email || '',
          provider: providerInfo.label,
          role: profileRow.role,
          plan: profileRow.plan,
          is_banned: Boolean(profileRow.is_banned),
          is_admin: isAdminUser(authUser),
          can_host: canUserHost(authUser),
          created_at: profileRow.created_at
        };
      }
    );

    const liveRoomsList = [];
    let liveParticipants = 0;
    let liveVoiceUsers = 0;

    for (const room of rooms.values()) {
      const pCount = room.participants.size;
      const vCount = room.voiceUsers.size;
      liveParticipants += pCount;
      liveVoiceUsers += vCount;
      liveRoomsList.push({
        code: room.code,
        title: room.title || 'Watch Party',
        participantCount: pCount,
        voiceCount: vCount,
        hasScreenShare: Boolean(room.screenSharerId),
        isSaved: Boolean(room.isSaved)
      });
    }

    res.status(200).json({
      ok: true,
      generatedAt: new Date(nowMs).toISOString(),
      counts: {
        totalUsers: Number(totalUsersRes.count || allAuthUsers.length || 0),
        signupsLast24h: Number(signups24hRes.count || 0),
        signupsLast7d: Number(signups7dRes.count || 0),
        totalSavedRooms: Number(totalSavedRoomsRes.count || 0),
        openReports: Number(openReportsRes.count || 0),
        totalBans: Number(totalBansRes.count || 0),
        liveRooms: rooms.size,
        liveParticipants,
        liveVoiceUsers
      },
      providerCounts,
      recentUsers,
      recentReports: Array.isArray(recentReportsRes.data) ? recentReportsRes.data : [],
      liveRoomsList
    });
  } catch {
    res.status(500).json({ error: 'Unable to load admin stats.' });
  }
});

// Toggle per-user hosting permission in auth.users.app_metadata (preserves existing keys)
app.patch('/api/admin/users/:userId/hosting', requireAuth, requireAdmin, adminRateLimiter, async (req, res) => {
  const userId = stripControlChars(req.params.userId);
  if (!UUID_REGEX.test(userId)) {
    res.status(400).json({ error: 'Invalid user ID format.' });
    return;
  }

  if (typeof req.body?.canHost !== 'boolean') {
    res.status(400).json({ error: 'canHost must be a boolean (true or false).' });
    return;
  }

  const nextCanHost = req.body.canHost;
  if (userId === req.profile.id && !nextCanHost) {
    res.status(400).json({ error: 'You cannot revoke hosting access from your own admin account.' });
    return;
  }

  try {
    const { data: targetData, error: fetchErr } = await supabaseAdmin.auth.admin.getUserById(userId);
    if (fetchErr || !targetData?.user) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    const targetUser = targetData.user;
    if (targetUser.app_metadata?.role === 'admin' && !nextCanHost) {
      res.status(400).json({ error: 'Cannot disable hosting access for an admin account.' });
      return;
    }

    const nextAppMetadata = {
      ...(targetUser.app_metadata || {}),
      can_host: nextCanHost
    };

    const { error: updateErr } = await supabaseAdmin.auth.admin.updateUserById(userId, {
      app_metadata: nextAppMetadata
    });

    if (updateErr) {
      res.status(500).json({ error: 'Could not update hosting access.' });
      return;
    }

    res.status(200).json({
      ok: true,
      userId,
      canHost: nextCanHost
    });
  } catch {
    res.status(500).json({ error: 'Unexpected error updating hosting access.' });
  }
});

// Serve static frontend files from /public
app.use(express.static(path.join(__dirname, 'public')));

// Fallback for root query URLs like /?room=ABC123
app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ==================== IN-MEMORY ROOM HELPERS ====================
async function generateUniqueRoomCode() {
  for (let attempt = 0; attempt < 25; attempt += 1) {
    let code = '';
    for (let i = 0; i < 6; i += 1) {
      const randomIndex = crypto.randomInt(0, CODE_CHARS.length);
      code += CODE_CHARS[randomIndex];
    }
    if (rooms.has(code)) continue;

    if (isSupabaseConfigured && supabaseAdmin) {
      const { data: existingSaved } = await supabaseAdmin
        .from('rooms')
        .select('code')
        .eq('code', code)
        .maybeSingle();
      if (existingSaved) continue;
    }

    return code;
  }
  throw new Error('Could not generate a unique room code');
}

function createInitialRoomState(defaultVideoUrl = '') {
  const classified = classifyVideoUrl(defaultVideoUrl);
  return {
    videoType: classified ? classified.videoType : 'none',
    videoUrl: classified ? classified.videoUrl : '',
    isPlaying: false,
    timestamp: 0,
    playbackRate: 1,
    lastUpdatedAt: Date.now()
  };
}

function getCurrentTimestamp(state) {
  if (!state.isPlaying || state.videoType === 'none') {
    return state.timestamp;
  }
  const elapsedSeconds = Math.max(0, (Date.now() - state.lastUpdatedAt) / 1000);
  return state.timestamp + elapsedSeconds * state.playbackRate;
}

function getSyncedStateSnapshot(state) {
  return {
    videoType: state.videoType,
    videoUrl: state.videoUrl,
    isPlaying: state.isPlaying,
    timestamp: getCurrentTimestamp(state),
    playbackRate: state.playbackRate,
    lastUpdatedAt: Date.now()
  };
}

function getParticipantsList(room) {
  return Array.from(room.participants.values());
}

function getMediaStateSnapshot(room) {
  const sharer = room.screenSharerId
    ? room.participants.get(room.screenSharerId)
    : null;

  return {
    voiceUsers: Array.from(room.voiceUsers.entries()).map(([id, info]) => ({
      id,
      muted: Boolean(info.muted),
      hostMuted: Boolean(info.hostMuted)
    })),
    screenSharerId: sharer ? room.screenSharerId : null,
    screenSharerName: sharer ? sharer.name : ''
  };
}

function canControlPlayback(participant) {
  return Boolean(
    participant && (participant.role === 'host' || participant.role === 'cohost')
  );
}

function formatTimestamp(totalSeconds) {
  const safeSeconds = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  const seconds = safeSeconds % 60;

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function sendSystemMessage(roomCode, text, showToast = false) {
  io.to(roomCode).emit('chatMessage', {
    id: crypto.randomUUID(),
    type: 'system',
    text,
    showToast,
    createdAt: Date.now()
  });
}

function getSocketContext(socket) {
  const roomCode = socketToRoom.get(socket.id);
  if (!roomCode) return null;

  const room = rooms.get(roomCode);
  if (!room) {
    socketToRoom.delete(socket.id);
    return null;
  }

  const participant = room.participants.get(socket.id);
  if (!participant) return null;

  return { room, participant };
}

function removeSocketFromRoom(socket, options = { silent: false }) {
  const roomCode = socketToRoom.get(socket.id);
  if (!roomCode) return;

  socketToRoom.delete(socket.id);
  socket.leave(roomCode);

  const room = rooms.get(roomCode);
  if (!room) return;

  const departing = room.participants.get(socket.id);
  if (!departing) return;

  const wasHost = departing.role === 'host';
  const wasInVoice = room.voiceUsers.delete(socket.id);
  const wasScreenSharer = room.screenSharerId === socket.id;
  if (wasScreenSharer) {
    room.screenSharerId = null;
  }

  room.participants.delete(socket.id);

  // Delete in-memory room state when the last user leaves (saved DB row in public.rooms stays intact)
  if (room.participants.size === 0) {
    rooms.delete(roomCode);
    return;
  }

  if (wasInVoice) {
    io.to(roomCode).emit('voice-peer-left', { peerId: socket.id });
  }

  if (wasScreenSharer) {
    io.to(roomCode).emit('screenshare-stopped', {
      sharerId: socket.id,
      reason: 'left'
    });
    sendSystemMessage(roomCode, `${departing.name} stopped sharing`, true);
  }

  if (!options.silent) {
    sendSystemMessage(roomCode, `${departing.name} left the room`);
  }

  // Live fallback Host transfer so active viewers aren't disrupted (public.rooms.owner_id stays intact)
  if (wasHost) {
    let nextHost = null;
    for (const candidate of room.participants.values()) {
      if (candidate.role === 'cohost') {
        nextHost = candidate;
        break;
      }
    }
    if (!nextHost) {
      nextHost = room.participants.values().next().value;
    }

    if (nextHost) {
      nextHost.role = 'host';
      room.hostId = nextHost.id;
      io.to(nextHost.id).emit('roleUpdated', { role: 'host' });
      sendSystemMessage(roomCode, `${nextHost.name} is now the Host`, true);
    }
  }

  io.to(roomCode).emit('participantsUpdate', getParticipantsList(room));
  io.to(roomCode).emit('mediaStateUpdate', getMediaStateSnapshot(room));
}

/**
 * Transfers live Host role back to the verified room owner when rejoining/reopening.
 */
function assignOwnerAsLiveHost(room, ownerSocketId) {
  for (const member of room.participants.values()) {
    if (member.id !== ownerSocketId && member.role === 'host') {
      member.role = 'cohost';
      io.to(member.id).emit('roleUpdated', { role: 'cohost' });
    }
  }
  const ownerParticipant = room.participants.get(ownerSocketId);
  if (ownerParticipant) {
    ownerParticipant.role = 'host';
  }
  room.hostId = ownerSocketId;
}

// ==================== SOCKET.IO HANDSHAKE AUTH ====================
async function hydrateSocketAuth(socket, rawToken) {
  const guestAuth = {
    isGuest: true,
    userId: null,
    profile: null,
    isGloballyBanned: false,
    isAdmin: false,
    canHost: false
  };

  const token = stripControlChars(rawToken);
  if (!token || !isSupabaseConfigured) {
    socket.data.auth = guestAuth;
    return guestAuth;
  }

  try {
    const verified = await verifyTokenAndLoadAccount(token);
    if (!verified) {
      socket.data.auth = guestAuth;
      return guestAuth;
    }

    socket.data.auth = {
      isGuest: false,
      userId: verified.profile.id,
      profile: verified.profile,
      isGloballyBanned: verified.isGloballyBanned,
      isAdmin: isAdminUser(verified.user),
      canHost: canUserHost(verified.user)
    };
    return socket.data.auth;
  } catch {
    socket.data.auth = guestAuth;
    return guestAuth;
  }
}

io.use(async (socket, next) => {
  await hydrateSocketAuth(socket, socket.handshake?.auth?.accessToken);
  next();
});

io.on('connection', (socket) => {
  // Allow client to sync updated JWT token after modal login/logout without page reload
  socket.on('auth-sync', async ({ accessToken } = {}, callback) => {
    const authState = await hydrateSocketAuth(socket, accessToken);
    if (typeof callback === 'function') {
      callback({
        ok: true,
        isGuest: authState.isGuest,
        profile: authState.profile
      });
    }
  });

  // ==================== HYBRID CREATE ROOM (ACCOUNT REQUIRED) ====================
  async function handleCreateRoom(payload = {}, callback) {
    if (!checkRateLimit(`sock-create:${getSocketIp(socket)}`, 60_000, 8)) {
      if (typeof callback === 'function') {
        callback({
          ok: false,
          code: 'RATE_LIMITED',
          error: 'Too many room creation attempts. Please wait a minute and try again.'
        });
      }
      return;
    }

    if (!isSupabaseConfigured || !supabaseAdmin) {
      if (typeof callback === 'function') {
        callback({
          ok: false,
          code: 'UNCONFIGURED',
          error: 'Account features are not configured yet. Guests can join existing rooms by code.'
        });
      }
      return;
    }

    // Re-check token if passed directly or use handshake auth
    if (payload.accessToken) {
      await hydrateSocketAuth(socket, payload.accessToken);
    }

    const auth = socket.data.auth;
    if (!auth || auth.isGuest || !auth.profile) {
      if (typeof callback === 'function') {
        callback({
          ok: false,
          code: 'AUTH_REQUIRED',
          error: 'Please log in or sign up to create and host a room.'
        });
      }
      return;
    }

    const banCheck = await checkUserBanStatus(auth.userId);
    if (auth.profile.is_banned || banCheck.isGloballyBanned) {
      if (typeof callback === 'function') {
        callback({
          ok: false,
          code: 'BANNED',
          error: 'Your account is suspended and cannot create rooms.'
        });
      }
      return;
    }

    if (!auth.canHost) {
      if (typeof callback === 'function') {
        callback({
          ok: false,
          code: 'HOST_DISABLED',
          error: "Your account doesn't have hosting access yet. Ask the admin to enable it—you can still join rooms using an invite link."
        });
      }
      return;
    }

    const hostDisplayName = sanitizeName(
      payload.displayName || auth.profile.display_name,
      auth.profile.display_name || 'Host'
    );

    const requestedSavedCode = stripControlChars(payload.roomCode).toUpperCase();

    try {
      // Flow A: Reopen an existing saved room owned by this user
      if (requestedSavedCode) {
        const { data: savedRoom, error: savedErr } = await supabaseAdmin
          .from('rooms')
          .select('code, owner_id, title, default_video_url, is_private')
          .eq('code', requestedSavedCode)
          .maybeSingle();

        if (savedErr || !savedRoom) {
          if (typeof callback === 'function') {
            callback({ ok: false, error: 'Saved room not found.' });
          }
          return;
        }

        if (savedRoom.owner_id !== auth.userId) {
          if (typeof callback === 'function') {
            callback({ ok: false, error: 'Only the room owner can reopen this saved room.' });
          }
          return;
        }

        await supabaseAdmin
          .from('rooms')
          .update({ last_active_at: new Date().toISOString() })
          .eq('code', savedRoom.code)
          .eq('owner_id', auth.userId);

        removeSocketFromRoom(socket);

        let room = rooms.get(savedRoom.code);
        const ownerParticipant = {
          id: socket.id,
          userId: auth.userId,
          isGuest: false,
          plan: auth.profile.plan || 'free',
          name: hostDisplayName,
          role: 'host'
        };

        if (room) {
          room.participants.set(socket.id, ownerParticipant);
          assignOwnerAsLiveHost(room, socket.id);
        } else {
          room = {
            code: savedRoom.code,
            title: savedRoom.title,
            ownerId: auth.userId,
            isSaved: true,
            hostId: socket.id,
            participants: new Map([[socket.id, ownerParticipant]]),
            state: createInitialRoomState(savedRoom.default_video_url),
            voiceUsers: new Map(),
            screenSharerId: null
          };
          rooms.set(savedRoom.code, room);
        }

        socketToRoom.set(socket.id, savedRoom.code);
        socket.join(savedRoom.code);

        if (typeof callback === 'function') {
          callback({
            ok: true,
            roomCode: savedRoom.code,
            roomTitle: room.title,
            isSaved: true,
            selfId: socket.id,
            role: 'host',
            state: getSyncedStateSnapshot(room.state),
            participants: getParticipantsList(room),
            mediaState: getMediaStateSnapshot(room)
          });
        }

        io.to(savedRoom.code).emit('participantsUpdate', getParticipantsList(room));
        sendSystemMessage(
          savedRoom.code,
          `${hostDisplayName} opened saved room "${room.title}"`,
          true
        );
        return;
      }

      // Flow B: Create a brand-new room (optionally saved to public.rooms)
      const saveRoom = Boolean(payload.saveRoom);
      const roomTitle = sanitizeRoomTitle(payload.title, `${hostDisplayName}'s Room`);
      const urlValidation = validateHttpUrl(payload.defaultVideoUrl || '');
      if (!urlValidation.ok) {
        if (typeof callback === 'function') {
          callback({ ok: false, error: urlValidation.error });
        }
        return;
      }

      const code = await generateUniqueRoomCode();

      if (saveRoom) {
        const { error: insertErr } = await supabaseAdmin.from('rooms').insert({
          code,
          owner_id: auth.userId,
          title: roomTitle,
          default_video_url: urlValidation.url,
          is_private: payload.isPrivate !== false,
          last_active_at: new Date().toISOString()
        });

        if (insertErr) {
          if (typeof callback === 'function') {
            callback({
              ok: false,
              error: 'Could not save room in database. Verify supabase/schema.sql has been applied.'
            });
          }
          return;
        }
      }

      removeSocketFromRoom(socket);

      const hostParticipant = {
        id: socket.id,
        userId: auth.userId,
        isGuest: false,
        plan: auth.profile.plan || 'free',
        name: hostDisplayName,
        role: 'host'
      };

      const room = {
        code,
        title: roomTitle,
        ownerId: auth.userId,
        isSaved: saveRoom,
        hostId: socket.id,
        participants: new Map([[socket.id, hostParticipant]]),
        state: createInitialRoomState(urlValidation.url),
        voiceUsers: new Map(),
        screenSharerId: null
      };

      rooms.set(code, room);
      socketToRoom.set(socket.id, code);
      socket.join(code);

      if (typeof callback === 'function') {
        callback({
          ok: true,
          roomCode: code,
          roomTitle: room.title,
          isSaved: saveRoom,
          selfId: socket.id,
          role: 'host',
          state: getSyncedStateSnapshot(room.state),
          participants: getParticipantsList(room),
          mediaState: getMediaStateSnapshot(room)
        });
      }

      sendSystemMessage(code, `${hostDisplayName} created room ${code}`);
    } catch {
      if (typeof callback === 'function') {
        callback({ ok: false, error: 'Unexpected error creating room.' });
      }
    }
  }

  socket.on('create-room', handleCreateRoom);
  socket.on('createRoom', handleCreateRoom);

  // ==================== HYBRID JOIN ROOM (GUESTS ALLOWED) ====================
  async function handleJoinRoom(payload = {}, callback) {
    if (!checkRateLimit(`sock-join:${getSocketIp(socket)}`, 60_000, 15)) {
      if (typeof callback === 'function') {
        callback({
          ok: false,
          code: 'RATE_LIMITED',
          error: 'Too many join attempts. Please wait a minute and try again.'
        });
      }
      return;
    }

    const normalizedCode = stripControlChars(payload.roomCode).toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(normalizedCode)) {
      if (typeof callback === 'function') {
        callback({ ok: false, error: 'Please enter a valid 6-character room code.' });
      }
      return;
    }

    if (payload.accessToken) {
      await hydrateSocketAuth(socket, payload.accessToken);
    }

    const auth = socket.data.auth;

    // If user is signed in, enforce both global and room-specific bans
    if (auth && !auth.isGuest && auth.userId) {
      const banStatus = await checkUserBanStatus(auth.userId, normalizedCode);
      if (auth.profile?.is_banned || banStatus.isGloballyBanned || banStatus.isRoomBanned) {
        if (typeof callback === 'function') {
          callback({
            ok: false,
            code: 'BANNED',
            error: banStatus.isRoomBanned
              ? 'You are banned from joining this room.'
              : 'Your account is suspended.'
          });
        }
        return;
      }
    }

    let room = rooms.get(normalizedCode);

    // If room is not currently live in memory, allow its signed-in owner (with hosting access) to auto-open it via join link
    if (!room && auth && !auth.isGuest && auth.userId && auth.canHost && isSupabaseConfigured && supabaseAdmin) {
      const { data: savedOwned } = await supabaseAdmin
        .from('rooms')
        .select('code, owner_id')
        .eq('code', normalizedCode)
        .maybeSingle();

      if (savedOwned && savedOwned.owner_id === auth.userId) {
        await handleCreateRoom(
          { roomCode: normalizedCode, displayName: payload.displayName },
          callback
        );
        return;
      }
    }

    if (!room) {
      if (typeof callback === 'function') {
        callback({
          ok: false,
          error: 'Room not found or not currently active. Ask the Host to open the room first.'
        });
      }
      return;
    }

    const alreadyInThisRoom = room.participants.has(socket.id);
    if (!alreadyInThisRoom && room.participants.size >= MAX_ROOM_SIZE) {
      if (typeof callback === 'function') {
        callback({
          ok: false,
          code: 'ROOM_FULL',
          error: `This room is full (max ${MAX_ROOM_SIZE} people).`
        });
      }
      return;
    }

    removeSocketFromRoom(socket);

    const name = sanitizeName(
      payload.displayName || auth?.profile?.display_name,
      auth?.profile?.display_name || 'Guest'
    );

    const isReturningOwner = Boolean(
      auth &&
        !auth.isGuest &&
        auth.userId &&
        auth.canHost &&
        room.ownerId &&
        auth.userId === room.ownerId
    );

    const participant = {
      id: socket.id,
      userId: auth && !auth.isGuest ? auth.userId : null,
      isGuest: Boolean(!auth || auth.isGuest),
      plan: auth?.profile?.plan || 'free',
      name,
      role: isReturningOwner ? 'host' : 'viewer'
    };

    room.participants.set(socket.id, participant);
    if (isReturningOwner) {
      assignOwnerAsLiveHost(room, socket.id);
      if (room.isSaved && isSupabaseConfigured && supabaseAdmin) {
        supabaseAdmin
          .from('rooms')
          .update({ last_active_at: new Date().toISOString() })
          .eq('code', normalizedCode)
          .eq('owner_id', auth.userId)
          .then(() => {})
          .catch(() => {});
      }
    }

    socketToRoom.set(socket.id, normalizedCode);
    socket.join(normalizedCode);

    if (typeof callback === 'function') {
      callback({
        ok: true,
        roomCode: normalizedCode,
        roomTitle: room.title || '',
        isSaved: Boolean(room.isSaved),
        selfId: socket.id,
        role: participant.role,
        state: getSyncedStateSnapshot(room.state),
        participants: getParticipantsList(room),
        mediaState: getMediaStateSnapshot(room)
      });
    }

    io.to(normalizedCode).emit('participantsUpdate', getParticipantsList(room));
    io.to(normalizedCode).emit('mediaStateUpdate', getMediaStateSnapshot(room));
    sendSystemMessage(
      normalizedCode,
      isReturningOwner
        ? `${name} rejoined and reclaimed Host`
        : `${name} joined the room`,
      true
    );

    if (room.screenSharerId && room.screenSharerId !== socket.id) {
      io.to(room.screenSharerId).emit('screenshare-viewer-joined', {
        viewerId: socket.id
      });
    }
  }

  socket.on('join-room', handleJoinRoom);
  socket.on('joinRoom', handleJoinRoom);

  // 3. Leave current room voluntarily
  socket.on('leaveRoom', () => {
    removeSocketFromRoom(socket);
  });

  // 4. Request fresh live playback timestamp (used after player ready or tab wake)
  socket.on('requestSync', (_payload, callback) => {
    const ctx = getSocketContext(socket);
    if (!ctx) return;

    const snapshot = getSyncedStateSnapshot(ctx.room.state);
    if (typeof callback === 'function') {
      callback({
        ok: true,
        state: snapshot,
        mediaState: getMediaStateSnapshot(ctx.room)
      });
    } else {
      socket.emit('driftSync', snapshot);
    }
  });

  // 5. Load a YouTube or Direct HTML5 video URL (Host / Co-Host only)
  socket.on('loadVideo', ({ videoType, videoUrl } = {}, callback) => {
    const ctx = getSocketContext(socket);
    if (!ctx || !canControlPlayback(ctx.participant)) {
      if (typeof callback === 'function') {
        callback({ ok: false, error: 'Only the Host or a Co-Host can load videos.' });
      }
      return;
    }

    if (!checkRateLimit(`sock-ctrl:${socket.id}`, 10_000, 25)) {
      if (typeof callback === 'function') {
        callback({ ok: false, error: 'Slow down — too many playback actions.' });
      }
      return;
    }

    const urlCheck = validateHttpUrl(videoUrl);
    if (!['youtube', 'html5'].includes(videoType) || !urlCheck.ok || !urlCheck.url) {
      if (typeof callback === 'function') {
        callback({
          ok: false,
          error: urlCheck.error || 'Please provide a valid YouTube or direct video URL.'
        });
      }
      return;
    }

    const trimmedUrl = urlCheck.url;

    ctx.room.state = {
      videoType,
      videoUrl: trimmedUrl,
      isPlaying: !ctx.room.screenSharerId,
      timestamp: 0,
      playbackRate: 1,
      lastUpdatedAt: Date.now()
    };

    const snapshot = getSyncedStateSnapshot(ctx.room.state);
    io.to(ctx.room.code).emit('stateUpdate', {
      state: snapshot,
      actorId: socket.id,
      action: 'loadVideo'
    });

    const sourceLabel = videoType === 'youtube' ? 'YouTube' : 'direct HTML5';
    sendSystemMessage(
      ctx.room.code,
      `${ctx.participant.name} loaded a new ${sourceLabel} video`,
      true
    );

    if (typeof callback === 'function') {
      callback({ ok: true });
    }
  });

  // 6. Play video (Host / Co-Host only)
  socket.on('play', ({ timestamp } = {}) => {
    const ctx = getSocketContext(socket);
    if (!ctx || !canControlPlayback(ctx.participant)) return;
    if (ctx.room.state.videoType === 'none' || ctx.room.screenSharerId) return;
    if (!checkRateLimit(`sock-ctrl:${socket.id}`, 10_000, 25)) return;

    const nextTimestamp =
      Number.isFinite(Number(timestamp)) && Number(timestamp) >= 0
        ? Number(timestamp)
        : getCurrentTimestamp(ctx.room.state);

    ctx.room.state.isPlaying = true;
    ctx.room.state.timestamp = nextTimestamp;
    ctx.room.state.lastUpdatedAt = Date.now();

    io.to(ctx.room.code).emit('stateUpdate', {
      state: getSyncedStateSnapshot(ctx.room.state),
      actorId: socket.id,
      action: 'play'
    });

    sendSystemMessage(ctx.room.code, `${ctx.participant.name} played the video`, true);
  });

  // 7. Pause video (Host / Co-Host only)
  socket.on('pause', ({ timestamp, ended = false } = {}) => {
    const ctx = getSocketContext(socket);
    if (!ctx || !canControlPlayback(ctx.participant)) return;
    if (ctx.room.state.videoType === 'none') return;
    if (!checkRateLimit(`sock-ctrl:${socket.id}`, 10_000, 25)) return;

    if (ended && !ctx.room.state.isPlaying) return;

    const nextTimestamp =
      Number.isFinite(Number(timestamp)) && Number(timestamp) >= 0
        ? Number(timestamp)
        : getCurrentTimestamp(ctx.room.state);

    ctx.room.state.isPlaying = false;
    ctx.room.state.timestamp = nextTimestamp;
    ctx.room.state.lastUpdatedAt = Date.now();

    io.to(ctx.room.code).emit('stateUpdate', {
      state: getSyncedStateSnapshot(ctx.room.state),
      actorId: socket.id,
      action: ended ? 'ended' : 'pause'
    });

    if (!ended) {
      sendSystemMessage(ctx.room.code, `${ctx.participant.name} paused the video`, true);
    }
  });

  // 8. Seek to timestamp (Host / Co-Host only)
  socket.on('seek', ({ timestamp } = {}) => {
    const ctx = getSocketContext(socket);
    if (!ctx || !canControlPlayback(ctx.participant)) return;
    if (ctx.room.state.videoType === 'none') return;
    if (!checkRateLimit(`sock-ctrl:${socket.id}`, 10_000, 25)) return;

    const targetTime = Number(timestamp);
    if (!Number.isFinite(targetTime) || targetTime < 0) return;

    ctx.room.state.timestamp = targetTime;
    ctx.room.state.lastUpdatedAt = Date.now();

    io.to(ctx.room.code).emit('stateUpdate', {
      state: getSyncedStateSnapshot(ctx.room.state),
      actorId: socket.id,
      action: 'seek'
    });

    sendSystemMessage(
      ctx.room.code,
      `${ctx.participant.name} jumped to ${formatTimestamp(targetTime)}`,
      true
    );
  });

  // 9. Change playback speed (Host / Co-Host only)
  socket.on('speed', ({ playbackRate, timestamp } = {}) => {
    const ctx = getSocketContext(socket);
    if (!ctx || !canControlPlayback(ctx.participant)) return;
    if (ctx.room.state.videoType === 'none') return;
    if (!checkRateLimit(`sock-ctrl:${socket.id}`, 10_000, 25)) return;

    const nextRate = Number(playbackRate);
    if (!ALLOWED_SPEEDS.includes(nextRate)) return;
    if (ctx.room.state.playbackRate === nextRate) return;

    const currentPos =
      Number.isFinite(Number(timestamp)) && Number(timestamp) >= 0
        ? Number(timestamp)
        : getCurrentTimestamp(ctx.room.state);

    ctx.room.state.timestamp = currentPos;
    ctx.room.state.playbackRate = nextRate;
    ctx.room.state.lastUpdatedAt = Date.now();

    io.to(ctx.room.code).emit('stateUpdate', {
      state: getSyncedStateSnapshot(ctx.room.state),
      actorId: socket.id,
      action: 'speed'
    });

    sendSystemMessage(
      ctx.room.code,
      `${ctx.participant.name} changed speed to ${nextRate}x`,
      true
    );
  });

  // 10. Host delegates or revokes Co-Host playback control
  socket.on('toggleControl', ({ targetId } = {}) => {
    const ctx = getSocketContext(socket);
    if (!ctx || ctx.participant.role !== 'host') return;
    if (!targetId || targetId === socket.id) return;

    const target = ctx.room.participants.get(targetId);
    if (!target) return;

    target.role = target.role === 'cohost' ? 'viewer' : 'cohost';

    io.to(target.id).emit('roleUpdated', { role: target.role });
    io.to(ctx.room.code).emit('participantsUpdate', getParticipantsList(ctx.room));

    if (target.role === 'viewer' && ctx.room.screenSharerId === target.id) {
      ctx.room.screenSharerId = null;
      io.to(ctx.room.code).emit('screenshare-stopped', {
        sharerId: target.id,
        reason: 'role-revoked'
      });
      io.to(ctx.room.code).emit('mediaStateUpdate', getMediaStateSnapshot(ctx.room));
      sendSystemMessage(ctx.room.code, `${target.name} stopped sharing`, true);
    }

    const actionText =
      target.role === 'cohost'
        ? `${ctx.participant.name} granted Co-Host control to ${target.name}`
        : `${ctx.participant.name} revoked Co-Host control from ${target.name}`;
    sendSystemMessage(ctx.room.code, actionText, true);
  });

  // 11. Host kicks a participant from the room
  socket.on('kickUser', ({ targetId } = {}) => {
    const ctx = getSocketContext(socket);
    if (!ctx || ctx.participant.role !== 'host') return;
    if (!targetId || targetId === socket.id) return;

    const target = ctx.room.participants.get(targetId);
    if (!target) return;

    const targetSocket = io.sockets.sockets.get(targetId);
    if (targetSocket) {
      removeSocketFromRoom(targetSocket, { silent: true });
      targetSocket.emit('kicked', {
        message: `You were removed from room ${ctx.room.code} by the Host.`
      });
    } else {
      const wasInVoice = ctx.room.voiceUsers.delete(targetId);
      const wasScreenSharer = ctx.room.screenSharerId === targetId;
      if (wasScreenSharer) {
        ctx.room.screenSharerId = null;
      }
      ctx.room.participants.delete(targetId);
      socketToRoom.delete(targetId);

      if (wasInVoice) {
        io.to(ctx.room.code).emit('voice-peer-left', { peerId: targetId });
      }
      if (wasScreenSharer) {
        io.to(ctx.room.code).emit('screenshare-stopped', {
          sharerId: targetId,
          reason: 'kicked'
        });
      }
    }

    if (rooms.has(ctx.room.code)) {
      io.to(ctx.room.code).emit('participantsUpdate', getParticipantsList(ctx.room));
      io.to(ctx.room.code).emit('mediaStateUpdate', getMediaStateSnapshot(ctx.room));
      sendSystemMessage(
        ctx.room.code,
        `${ctx.participant.name} removed ${target.name} from the room`,
        true
      );
    }
  });

  // 12. Live text chat message
  socket.on('chatMessage', ({ text } = {}, callback) => {
    const ctx = getSocketContext(socket);
    if (!ctx) {
      if (typeof callback === 'function') {
        callback({ ok: false, error: 'Not currently in a room.' });
      }
      return;
    }

    if (!checkRateLimit(`sock-chat:${socket.id}`, 10_000, 12)) {
      if (typeof callback === 'function') {
        callback({ ok: false, error: 'Slow down — too many messages.' });
      }
      return;
    }

    const cleanedText = stripControlChars(text).slice(0, 500);
    if (!cleanedText) {
      if (typeof callback === 'function') {
        callback({ ok: false, error: 'Message cannot be empty.' });
      }
      return;
    }

    io.to(ctx.room.code).emit('chatMessage', {
      id: crypto.randomUUID(),
      type: 'user',
      senderId: socket.id,
      senderName: ctx.participant.name,
      senderRole: ctx.participant.role,
      text: cleanedText,
      createdAt: Date.now()
    });

    if (typeof callback === 'function') {
      callback({ ok: true });
    }
  });

  // ==================== PHASE 2: VOICE CHAT SIGNALING ====================
  socket.on('voice-join', ({ muted = false } = {}, callback) => {
    const ctx = getSocketContext(socket);
    if (!ctx) {
      if (typeof callback === 'function') {
        callback({ ok: false, error: 'Not currently in a room.' });
      }
      return;
    }

    const alreadyInVoice = ctx.room.voiceUsers.has(socket.id);
    const existingVoiceEntry = ctx.room.voiceUsers.get(socket.id);
    const existingPeers = Array.from(ctx.room.voiceUsers.keys()).filter(
      (id) => id !== socket.id
    );

    const hostMuted = Boolean(existingVoiceEntry?.hostMuted);
    ctx.room.voiceUsers.set(socket.id, {
      muted: hostMuted ? true : Boolean(muted),
      hostMuted
    });

    const mediaState = getMediaStateSnapshot(ctx.room);
    if (typeof callback === 'function') {
      callback({
        ok: true,
        peers: existingPeers,
        hostMuted,
        mediaState
      });
    }

    io.to(ctx.room.code).emit('mediaStateUpdate', mediaState);
    if (!alreadyInVoice) {
      sendSystemMessage(ctx.room.code, `${ctx.participant.name} joined voice`, true);
    }
  });

  socket.on('voice-leave', () => {
    const ctx = getSocketContext(socket);
    if (!ctx) return;
    if (!ctx.room.voiceUsers.has(socket.id)) return;

    ctx.room.voiceUsers.delete(socket.id);
    io.to(ctx.room.code).emit('voice-peer-left', { peerId: socket.id });
    io.to(ctx.room.code).emit('mediaStateUpdate', getMediaStateSnapshot(ctx.room));
    sendSystemMessage(ctx.room.code, `${ctx.participant.name} left voice`, false);
  });

  socket.on('voice-toggle-mute', ({ muted } = {}) => {
    const ctx = getSocketContext(socket);
    if (!ctx) return;

    const voiceRecord = ctx.room.voiceUsers.get(socket.id);
    if (!voiceRecord) return;

    if (voiceRecord.hostMuted && !muted) {
      socket.emit('host-muted-you', { hostMuted: true });
      return;
    }

    voiceRecord.muted = Boolean(muted);
    io.to(ctx.room.code).emit('mediaStateUpdate', getMediaStateSnapshot(ctx.room));
  });

  socket.on('host-mute-user', ({ targetId } = {}) => {
    const ctx = getSocketContext(socket);
    if (!ctx || ctx.participant.role !== 'host') return;
    if (!targetId || targetId === socket.id) return;

    const targetParticipant = ctx.room.participants.get(targetId);
    const targetVoice = ctx.room.voiceUsers.get(targetId);
    if (!targetParticipant || !targetVoice) return;

    targetVoice.hostMuted = !targetVoice.hostMuted;
    if (targetVoice.hostMuted) {
      targetVoice.muted = true;
    }

    io.to(targetId).emit('host-muted-you', {
      hostMuted: targetVoice.hostMuted
    });
    io.to(ctx.room.code).emit('mediaStateUpdate', getMediaStateSnapshot(ctx.room));

    const msg = targetVoice.hostMuted
      ? `${ctx.participant.name} muted ${targetParticipant.name} in voice`
      : `${ctx.participant.name} allowed ${targetParticipant.name} to unmute`;
    sendSystemMessage(ctx.room.code, msg, true);
  });

  // ==================== PHASE 2: DESKTOP SCREEN SHARE SIGNALING ====================
  socket.on('screenshare-start', (_payload, callback) => {
    const ctx = getSocketContext(socket);
    if (!ctx || !canControlPlayback(ctx.participant)) {
      if (typeof callback === 'function') {
        callback({
          ok: false,
          error: 'Only the Host or a Co-Host can share their screen.'
        });
      }
      return;
    }

    if (ctx.room.screenSharerId && ctx.room.screenSharerId !== socket.id) {
      const activeSharer = ctx.room.participants.get(ctx.room.screenSharerId);
      if (activeSharer) {
        if (typeof callback === 'function') {
          callback({
            ok: false,
            error: `${activeSharer.name} is already sharing their screen.`
          });
        }
        return;
      }
    }

    if (ctx.room.state.isPlaying && ctx.room.state.videoType !== 'none') {
      ctx.room.state.timestamp = getCurrentTimestamp(ctx.room.state);
      ctx.room.state.isPlaying = false;
      ctx.room.state.lastUpdatedAt = Date.now();
      io.to(ctx.room.code).emit('stateUpdate', {
        state: getSyncedStateSnapshot(ctx.room.state),
        actorId: socket.id,
        action: 'pause'
      });
    }

    const wasAlreadySharing = ctx.room.screenSharerId === socket.id;
    ctx.room.screenSharerId = socket.id;

    const viewerIds = Array.from(ctx.room.participants.keys()).filter(
      (id) => id !== socket.id
    );
    const mediaState = getMediaStateSnapshot(ctx.room);

    if (typeof callback === 'function') {
      callback({
        ok: true,
        viewerIds,
        mediaState
      });
    }

    io.to(ctx.room.code).emit('screenshare-started', {
      sharerId: socket.id,
      sharerName: ctx.participant.name
    });
    io.to(ctx.room.code).emit('mediaStateUpdate', mediaState);

    if (!wasAlreadySharing) {
      sendSystemMessage(
        ctx.room.code,
        `${ctx.participant.name} started sharing their screen`,
        true
      );
    }
  });

  socket.on('screenshare-stop', () => {
    const ctx = getSocketContext(socket);
    if (!ctx || !ctx.room.screenSharerId) return;

    const isSharer = ctx.room.screenSharerId === socket.id;
    const isHost = ctx.participant.role === 'host';
    if (!isSharer && !isHost) return;

    const formerSharerId = ctx.room.screenSharerId;
    const formerSharer = ctx.room.participants.get(formerSharerId);
    ctx.room.screenSharerId = null;

    io.to(ctx.room.code).emit('screenshare-stopped', {
      sharerId: formerSharerId,
      reason: 'stopped'
    });
    io.to(ctx.room.code).emit('mediaStateUpdate', getMediaStateSnapshot(ctx.room));

    const sharerName = formerSharer ? formerSharer.name : ctx.participant.name;
    sendSystemMessage(ctx.room.code, `${sharerName} stopped sharing`, true);
  });

  // ==================== PHASE 2: WEBRTC PEER-TO-PEER RELAY ====================
  socket.on('webrtc-offer', ({ targetId, channel, sdp } = {}) => {
    const ctx = getSocketContext(socket);
    if (!ctx || !targetId || targetId === socket.id || !sdp) return;
    if (!ALLOWED_RTC_CHANNELS.includes(channel)) return;
    if (!ctx.room.participants.has(targetId)) return;

    if (channel === 'screen' && ctx.room.screenSharerId !== socket.id) return;
    if (
      channel === 'voice' &&
      (!ctx.room.voiceUsers.has(socket.id) || !ctx.room.voiceUsers.has(targetId))
    ) {
      return;
    }

    io.to(targetId).emit('webrtc-offer', {
      fromId: socket.id,
      channel,
      sdp
    });
  });

  socket.on('webrtc-answer', ({ targetId, channel, sdp } = {}) => {
    const ctx = getSocketContext(socket);
    if (!ctx || !targetId || targetId === socket.id || !sdp) return;
    if (!ALLOWED_RTC_CHANNELS.includes(channel)) return;
    if (!ctx.room.participants.has(targetId)) return;

    io.to(targetId).emit('webrtc-answer', {
      fromId: socket.id,
      channel,
      sdp
    });
  });

  socket.on('webrtc-ice-candidate', ({ targetId, channel, candidate } = {}) => {
    const ctx = getSocketContext(socket);
    if (!ctx || !targetId || targetId === socket.id || !candidate) return;
    if (!ALLOWED_RTC_CHANNELS.includes(channel)) return;
    if (!ctx.room.participants.has(targetId)) return;

    io.to(targetId).emit('webrtc-ice-candidate', {
      fromId: socket.id,
      channel,
      candidate
    });
  });

  // 13. Clean up on socket disconnect
  socket.on('disconnect', () => {
    removeSocketFromRoom(socket);
  });
});

// Periodic server drift-check broadcast every 4 seconds for active playing rooms
setInterval(() => {
  for (const room of rooms.values()) {
    if (room.state.isPlaying && room.state.videoType !== 'none' && !room.screenSharerId) {
      io.to(room.code).emit('driftSync', getSyncedStateSnapshot(room.state));
    }
  }
}, 4000);

server.listen(PORT, HOST, () => {
  console.log(`WatchTogether server listening on http://${HOST}:${PORT} (local: http://localhost:${PORT})`);
});
