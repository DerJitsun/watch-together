const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');

const app = express();
app.set('trust proxy', 1);

const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const HOST = '0.0.0.0';
const ALLOWED_SPEEDS = [0.5, 1, 1.25, 1.5, 2];
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ALLOWED_RTC_CHANNELS = ['voice', 'screen'];

// In-memory state (no database):
// rooms: roomCode -> {
//   code,
//   hostId,
//   participants: Map<socketId, { id, name, role }>,
//   state: { videoType, videoUrl, isPlaying, timestamp, playbackRate, lastUpdatedAt },
//   voiceUsers: Map<socketId, { muted: boolean, hostMuted: boolean }>,
//   screenSharerId: string | null
// }
// socketToRoom: socketId -> roomCode
const rooms = new Map();
const socketToRoom = new Map();

// Lightweight health check endpoint for Render
app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok' });
});

// Phase 2 WebRTC ICE servers endpoint (STUN default + optional TURN via env vars)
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

// Serve static frontend files from /public
app.use(express.static(path.join(__dirname, 'public')));

// Fallback for root query URLs like /?room=ABC123
app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

/**
 * Generates a unique 6-character uppercase room code.
 */
function generateRoomCode() {
  let code = '';
  do {
    code = '';
    for (let i = 0; i < 6; i += 1) {
      const randomIndex = crypto.randomInt(0, CODE_CHARS.length);
      code += CODE_CHARS[randomIndex];
    }
  } while (rooms.has(code));
  return code;
}

/**
 * Cleans up a user-provided display name.
 */
function sanitizeName(rawName) {
  const cleaned = String(rawName || '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, 24);
  return cleaned || 'Guest';
}

/**
 * Creates a fresh default playback state object for a room.
 */
function createInitialRoomState() {
  return {
    videoType: 'none', // 'youtube' | 'html5' | 'none'
    videoUrl: '',
    isPlaying: false,
    timestamp: 0,
    playbackRate: 1,
    lastUpdatedAt: Date.now()
  };
}

/**
 * Calculates the live video playback position based on elapsed wall-clock time.
 */
function getCurrentTimestamp(state) {
  if (!state.isPlaying || state.videoType === 'none') {
    return state.timestamp;
  }
  const elapsedSeconds = Math.max(0, (Date.now() - state.lastUpdatedAt) / 1000);
  return state.timestamp + elapsedSeconds * state.playbackRate;
}

/**
 * Returns a snapshot of the room state with an up-to-date elapsed timestamp.
 */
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

/**
 * Converts a room's participants Map into a plain array for clients.
 */
function getParticipantsList(room) {
  return Array.from(room.participants.values());
}

/**
 * Serializes Phase 2 voice and screen-share state for clients.
 */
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

/**
 * Checks whether a participant is allowed to control video playback or share screen.
 */
function canControlPlayback(participant) {
  return Boolean(
    participant && (participant.role === 'host' || participant.role === 'cohost')
  );
}

/**
 * Formats seconds into M:SS or H:MM:SS for readable chat notifications.
 */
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

/**
 * Broadcasts a system message to the room chat (and optionally triggers a UI toast).
 */
function sendSystemMessage(roomCode, text, showToast = false) {
  io.to(roomCode).emit('chatMessage', {
    id: crypto.randomUUID(),
    type: 'system',
    text,
    showToast,
    createdAt: Date.now()
  });
}

/**
 * Looks up the room and participant record for an active socket.
 */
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

/**
 * Removes a socket from its current room, cleans up voice/screen-share state,
 * transfers Host if needed, and deletes the room when the last participant leaves.
 */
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

  // Delete room from memory when the last user leaves
  if (room.participants.size === 0) {
    rooms.delete(roomCode);
    return;
  }

  // Notify remaining peers to close WebRTC connections for this departing user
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

  // Automatically transfer Host role to the next remaining user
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

io.on('connection', (socket) => {
  // 1. Create a new room
  socket.on('createRoom', ({ displayName } = {}, callback) => {
    removeSocketFromRoom(socket);

    const code = generateRoomCode();
    const name = sanitizeName(displayName);
    const hostParticipant = {
      id: socket.id,
      name,
      role: 'host'
    };

    const room = {
      code,
      hostId: socket.id,
      participants: new Map([[socket.id, hostParticipant]]),
      state: createInitialRoomState(),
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
        selfId: socket.id,
        role: 'host',
        state: getSyncedStateSnapshot(room.state),
        participants: getParticipantsList(room),
        mediaState: getMediaStateSnapshot(room)
      });
    }

    sendSystemMessage(code, `${name} created room ${code}`);
  });

  // 2. Join an existing room by 6-character code
  socket.on('joinRoom', ({ roomCode, displayName } = {}, callback) => {
    const normalizedCode = String(roomCode || '').trim().toUpperCase();
    const room = rooms.get(normalizedCode);

    if (!room) {
      if (typeof callback === 'function') {
        callback({
          ok: false,
          error: 'Room not found. Check the 6-character room code or create a new room.'
        });
      }
      return;
    }

    removeSocketFromRoom(socket);

    const name = sanitizeName(displayName);
    const viewerParticipant = {
      id: socket.id,
      name,
      role: 'viewer'
    };

    room.participants.set(socket.id, viewerParticipant);
    socketToRoom.set(socket.id, normalizedCode);
    socket.join(normalizedCode);

    if (typeof callback === 'function') {
      callback({
        ok: true,
        roomCode: normalizedCode,
        selfId: socket.id,
        role: 'viewer',
        state: getSyncedStateSnapshot(room.state),
        participants: getParticipantsList(room),
        mediaState: getMediaStateSnapshot(room)
      });
    }

    io.to(normalizedCode).emit('participantsUpdate', getParticipantsList(room));
    io.to(normalizedCode).emit('mediaStateUpdate', getMediaStateSnapshot(room));
    sendSystemMessage(normalizedCode, `${name} joined the room`, true);

    // If someone is actively sharing their screen, prompt them to connect to this new viewer
    if (room.screenSharerId && room.screenSharerId !== socket.id) {
      io.to(room.screenSharerId).emit('screenshare-viewer-joined', {
        viewerId: socket.id
      });
    }
  });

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

    const trimmedUrl = String(videoUrl || '').trim();
    if (!['youtube', 'html5'].includes(videoType) || !trimmedUrl) {
      if (typeof callback === 'function') {
        callback({ ok: false, error: 'Please provide a valid YouTube or direct video URL.' });
      }
      return;
    }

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

    // Avoid duplicate pause notifications if video naturally finishes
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

    // If active screen sharer loses Co-Host permission, stop their share automatically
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

    const cleanedText = String(text || '').trim().slice(0, 500);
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

    // Host force-mute cannot be overridden by viewer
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

    // Pause shared video playback on server so audio does not double up and timestamp is preserved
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

    // Enforce that only the active screen sharer can originate screen offers
    if (channel === 'screen' && ctx.room.screenSharerId !== socket.id) return;
    // Enforce that both peers are in voice for voice offers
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
