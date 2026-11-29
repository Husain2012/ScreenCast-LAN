import 'dotenv/config';
import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import QRCode from 'qrcode';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const server = createServer(app);
const io = new Server(server, {
  cors: {
    origin: false,
  },
  maxHttpBufferSize: 5 * 1024 * 1024,
  pingInterval: 15000,
  pingTimeout: 20000,
});

// Enable trust proxy to accurately read x-forwarded-for behind Render or other reverse proxies
app.set('trust proxy', true);

const PORT = process.env.PORT || 3000;
const STRICT_SAME_NETWORK =
  (process.env.STRICT_SAME_NETWORK ?? 'true').trim().toLowerCase() !== 'false';

// Active rooms: Map<roomCode, { code, hostSocketId, hostIp, senderSocketId, createdAt }>
const rooms = new Map();
// Reverse lookup: Map<socketId, { roomCode, role: 'host' | 'sender' }>
const socketMembership = new Map();

/**
 * Normalize an IP address string (strip IPv6-mapped IPv4 prefix and unify loopback).
 */
function normalizeIp(rawIp) {
  if (!rawIp || typeof rawIp !== 'string') return '';
  let ip = rawIp.trim();

  // Strip port if an IPv4 address includes :port
  if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(ip)) {
    ip = ip.split(':')[0];
  }

  // Strip IPv6-mapped IPv4 prefix
  if (ip.startsWith('::ffff:')) {
    ip = ip.slice(7);
  }

  // Unify loopback addresses for local development
  if (ip === '::1' || ip === '0:0:0:0:0:0:0:1') {
    ip = '127.0.0.1';
  }

  return ip;
}

/**
 * Extract client public IP from Express request or Socket.io handshake,
 * prioritizing x-forwarded-for when behind a trusted proxy like Render.
 */
function extractClientIpFromHeaders(headers, fallbackIp) {
  const forwardedFor = headers?.['x-forwarded-for'];
  if (forwardedFor) {
    const raw = Array.isArray(forwardedFor) ? forwardedFor[0] : forwardedFor;
    const firstIp = raw.split(',')[0]?.trim();
    if (firstIp) {
      return normalizeIp(firstIp);
    }
  }

  const realIp = headers?.['x-real-ip'];
  if (realIp) {
    const raw = Array.isArray(realIp) ? realIp[0] : realIp;
    if (raw?.trim()) {
      return normalizeIp(raw);
    }
  }

  return normalizeIp(fallbackIp || '');
}

function getExpressClientIp(req) {
  return extractClientIpFromHeaders(req.headers, req.ip || req.socket?.remoteAddress);
}

function getSocketClientIp(socket) {
  return extractClientIpFromHeaders(
    socket.handshake.headers,
    socket.request?.ip || socket.handshake.address
  );
}

/**
 * Mask an IP address for safe informational display (e.g. 192.168.x.x -> 192.168.*.*).
 */
function maskIpForDisplay(ip) {
  if (!ip) return 'غير معروف';
  if (ip === '127.0.0.1') return 'localhost';
  if (ip.includes('.')) {
    const parts = ip.split('.');
    if (parts.length === 4) {
      return `${parts[0]}.${parts[1]}.*.*`;
    }
  }
  if (ip.includes(':')) {
    const parts = ip.split(':').filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0]}:${parts[1]}:*:*`;
    }
  }
  return ip;
}

/**
 * Build a safe public base URL for QR join links from request/socket headers.
 */
function resolveBaseUrl(headers) {
  const rawHost = headers?.['x-forwarded-host'] || headers?.host;
  const hostValue = Array.isArray(rawHost) ? rawHost[0] : rawHost;

  if (hostValue && /^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(hostValue)) {
    const forwardedProto = headers?.['x-forwarded-proto'];
    const protoRaw = Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto;
    const isLocalHost =
      hostValue.startsWith('localhost') || hostValue.startsWith('127.0.0.1');
    const proto =
      protoRaw === 'https' || protoRaw === 'http'
        ? protoRaw
        : isLocalHost
        ? 'http'
        : 'https';
    return `${proto}://${hostValue}`;
  }

  if (process.env.APP_URL && /^https?:\/\//.test(process.env.APP_URL)) {
    return process.env.APP_URL.replace(/\/+$/, '');
  }

  return `http://localhost:${PORT}`;
}

/**
 * Generate a unique random 6-digit numeric room code.
 */
function generateRoomCode() {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const code = String(Math.floor(100000 + Math.random() * 900000));
    if (!rooms.has(code)) {
      return code;
    }
  }
  throw new Error('Failed to allocate unique room code');
}

function isValidRoomCode(code) {
  return typeof code === 'string' && /^\d{6}$/.test(code);
}

function leaveCurrentRoom(socket, reason = 'disconnected') {
  const membership = socketMembership.get(socket.id);
  if (!membership) return;

  const { roomCode, role } = membership;
  socketMembership.delete(socket.id);
  socket.leave(roomCode);

  const room = rooms.get(roomCode);
  if (!room) return;

  if (role === 'host' && room.hostSocketId === socket.id) {
    if (room.senderSocketId) {
      io.to(room.senderSocketId).emit('room:closed', {
        reason:
          reason === 'regenerated'
            ? 'تم إنشاء رمز غرفة جديد على الكمبيوتر.'
            : 'تم إغلاق الجلسة من جهاز الكمبيوتر.',
      });
      socketMembership.delete(room.senderSocketId);
      const senderSocket = io.sockets.sockets.get(room.senderSocketId);
      if (senderSocket) {
        senderSocket.leave(roomCode);
      }
    }
    rooms.delete(roomCode);
  } else if (role === 'sender' && room.senderSocketId === socket.id) {
    room.senderSocketId = null;
    io.to(room.hostSocketId).emit('peer:left', { reason });
  }
}

// Serve static frontend files from /public
app.use(express.static(path.join(__dirname, 'public')));

// Public runtime configuration endpoint (non-sensitive)
app.get('/api/config', (req, res) => {
  const clientIp = getExpressClientIp(req);
  res.json({
    strictSameNetwork: STRICT_SAME_NETWORK,
    networkHint: maskIpForDisplay(clientIp),
  });
});

// QR Code SVG/DataURL endpoint for a valid 6-digit room
app.get('/api/qr', async (req, res) => {
  const room = typeof req.query.room === 'string' ? req.query.room.trim() : '';
  if (!isValidRoomCode(room)) {
    return res.status(400).json({ error: 'رمز الغرفة غير صالح' });
  }

  const baseUrl = resolveBaseUrl(req.headers);
  const joinUrl = `${baseUrl}/?room=${room}`;

  try {
    const qrDataUrl = await QRCode.toDataURL(joinUrl, {
      width: 320,
      margin: 2,
      color: {
        dark: '#0B0F17',
        light: '#FFFFFF',
      },
    });
    return res.json({ room, joinUrl, qrDataUrl });
  } catch (err) {
    return res.status(500).json({ error: 'تعذر توليد رمز QR' });
  }
});

// Health check for Render
app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok', activeRooms: rooms.size });
});

io.on('connection', (socket) => {
  const clientIp = getSocketClientIp(socket);

  // Computer (Receiver) creates a new 6-digit room
  socket.on('room:create', async (callback) => {
    try {
      leaveCurrentRoom(socket, 'regenerated');

      const roomCode = generateRoomCode();
      const baseUrl = resolveBaseUrl(socket.handshake.headers);
      const joinUrl = `${baseUrl}/?room=${roomCode}`;

      const qrDataUrl = await QRCode.toDataURL(joinUrl, {
        width: 320,
        margin: 2,
        color: {
          dark: '#0B0F17',
          light: '#FFFFFF',
        },
      });

      rooms.set(roomCode, {
        code: roomCode,
        hostSocketId: socket.id,
        hostIp: clientIp,
        senderSocketId: null,
        createdAt: Date.now(),
      });
      socketMembership.set(socket.id, { roomCode, role: 'host' });
      socket.join(roomCode);

      const payload = {
        ok: true,
        roomCode,
        joinUrl,
        qrDataUrl,
        strictSameNetwork: STRICT_SAME_NETWORK,
        networkHint: maskIpForDisplay(clientIp),
      };

      if (typeof callback === 'function') {
        callback(payload);
      } else {
        socket.emit('room:created', payload);
      }
    } catch (err) {
      const errorPayload = {
        ok: false,
        error: 'حدث خطأ أثناء إنشاء الغرفة. حاول مرة أخرى.',
      };
      if (typeof callback === 'function') {
        callback(errorPayload);
      }
    }
  });

  // Phone (Sender) attempts to join the Computer's room
  socket.on('room:join', (data, callback) => {
    const respond = (payload) => {
      if (typeof callback === 'function') callback(payload);
    };

    const rawCode = typeof data?.roomCode === 'string' ? data.roomCode.trim() : '';
    if (!isValidRoomCode(rawCode)) {
      return respond({
        ok: false,
        code: 'INVALID_CODE',
        error: 'يرجى إدخال رمز غرفة مكون من 6 أرقام صحيحة.',
      });
    }

    const room = rooms.get(rawCode);
    if (!room) {
      return respond({
        ok: false,
        code: 'ROOM_NOT_FOUND',
        error: 'الغرفة غير موجودة أو انتهت صلاحيتها. تأكد من الرمز المعروض على الكمبيوتر.',
      });
    }

    // Enforce Same Wi-Fi / LAN check if STRICT_SAME_NETWORK is enabled
    if (STRICT_SAME_NETWORK && room.hostIp !== clientIp) {
      return respond({
        ok: false,
        code: 'DIFFERENT_NETWORK',
        error: 'عذراً، يجب أن يكون الهاتف والكمبيوتر متصلين بنفس شبكة Wi-Fi',
      });
    }

    // Check if another active sender is already in this room
    if (
      room.senderSocketId &&
      room.senderSocketId !== socket.id &&
      io.sockets.sockets.get(room.senderSocketId)
    ) {
      return respond({
        ok: false,
        code: 'ROOM_BUSY',
        error: 'يوجد هاتف آخر متصل بالفعل بهذه الغرفة.',
      });
    }

    // Detach from any previous room before joining new one
    leaveCurrentRoom(socket, 'switched');

    room.senderSocketId = socket.id;
    socketMembership.set(socket.id, { roomCode: rawCode, role: 'sender' });
    socket.join(rawCode);

    io.to(room.hostSocketId).emit('peer:joined', {
      roomCode: rawCode,
      networkVerified: STRICT_SAME_NETWORK ? room.hostIp === clientIp : true,
      strictSameNetwork: STRICT_SAME_NETWORK,
    });

    return respond({
      ok: true,
      roomCode: rawCode,
      strictSameNetwork: STRICT_SAME_NETWORK,
      networkHint: maskIpForDisplay(clientIp),
    });
  });

  // Phone leaves room cleanly
  socket.on('room:leave', () => {
    leaveCurrentRoom(socket, 'left');
  });

  // Host kicks/disconnects current phone without closing room
  socket.on('peer:kick', () => {
    const membership = socketMembership.get(socket.id);
    if (!membership || membership.role !== 'host') return;
    const room = rooms.get(membership.roomCode);
    if (!room || !room.senderSocketId) return;

    const senderId = room.senderSocketId;
    room.senderSocketId = null;
    socketMembership.delete(senderId);

    const senderSocket = io.sockets.sockets.get(senderId);
    if (senderSocket) {
      senderSocket.leave(room.code);
      senderSocket.emit('room:kicked', {
        reason: 'تم قطع الاتصال من جهاز الكمبيوتر.',
      });
    }
    socket.emit('peer:left', { reason: 'kicked' });
  });

  // WebRTC SDP Offer (Sender -> Host)
  socket.on('webrtc:offer', (data) => {
    const membership = socketMembership.get(socket.id);
    if (!membership || membership.role !== 'sender') return;
    const room = rooms.get(membership.roomCode);
    if (!room || room.senderSocketId !== socket.id) return;
    if (!data?.sdp || typeof data.sdp !== 'object') return;

    const allowedModes = new Set(['screen', 'camera-back', 'camera-front']);
    const mode = allowedModes.has(data.mode) ? data.mode : 'screen';
    const fallbackReason =
      typeof data.fallbackReason === 'string' ? data.fallbackReason.slice(0, 240) : '';

    io.to(room.hostSocketId).emit('webrtc:offer', {
      sdp: data.sdp,
      mode,
      fallbackReason,
    });
  });

  // WebRTC SDP Answer (Host -> Sender)
  socket.on('webrtc:answer', (data) => {
    const membership = socketMembership.get(socket.id);
    if (!membership || membership.role !== 'host') return;
    const room = rooms.get(membership.roomCode);
    if (!room || !room.senderSocketId) return;
    if (!data?.sdp || typeof data.sdp !== 'object') return;

    io.to(room.senderSocketId).emit('webrtc:answer', {
      sdp: data.sdp,
    });
  });

  // WebRTC ICE Candidate exchange (validated within room)
  socket.on('webrtc:ice-candidate', (data) => {
    const membership = socketMembership.get(socket.id);
    if (!membership) return;
    const room = rooms.get(membership.roomCode);
    if (!room || !data?.candidate || typeof data.candidate !== 'object') return;

    const targetId =
      membership.role === 'sender' ? room.hostSocketId : room.senderSocketId;
    if (!targetId) return;

    io.to(targetId).emit('webrtc:ice-candidate', {
      candidate: data.candidate,
    });
  });

  // Stream mode / fallback status updates (Sender -> Host)
  socket.on('stream:status', (data) => {
    const membership = socketMembership.get(socket.id);
    if (!membership || membership.role !== 'sender') return;
    const room = rooms.get(membership.roomCode);
    if (!room || room.senderSocketId !== socket.id) return;

    const allowedStates = new Set([
      'screen',
      'camera-back',
      'camera-front',
      'snapshot',
      'fallback',
    ]);
    const state = allowedStates.has(data?.state) ? data.state : 'fallback';
    const reason =
      typeof data?.reason === 'string' ? data.reason.slice(0, 240) : '';

    io.to(room.hostSocketId).emit('stream:status', { state, reason });
  });

  // Alternative Mode 2: Quick image / screenshot share over verified room (Sender -> Host)
  socket.on('stream:snapshot', (data, callback) => {
    const respond = (payload) => {
      if (typeof callback === 'function') callback(payload);
    };
    const membership = socketMembership.get(socket.id);
    if (!membership || membership.role !== 'sender') {
      return respond({ ok: false, error: 'غير مصرح بإرسال المحتوى.' });
    }
    const room = rooms.get(membership.roomCode);
    if (!room || room.senderSocketId !== socket.id) {
      return respond({ ok: false, error: 'الغرفة غير متصلة.' });
    }

    const imageDataUrl = data?.imageDataUrl;
    if (
      typeof imageDataUrl !== 'string' ||
      imageDataUrl.length > 3_500_000 ||
      !/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(imageDataUrl)
    ) {
      return respond({ ok: false, error: 'صيغة الصورة غير صالحة أو حجمها كبير جداً.' });
    }

    const fileName =
      typeof data?.fileName === 'string' ? data.fileName.slice(0, 80) : 'لقطة من الهاتف';

    io.to(room.hostSocketId).emit('stream:snapshot', {
      imageDataUrl,
      fileName,
    });
    return respond({ ok: true });
  });

  // Stream lifecycle notifications (Sender -> Host)
  socket.on('stream:stopped', () => {
    const membership = socketMembership.get(socket.id);
    if (!membership || membership.role !== 'sender') return;
    const room = rooms.get(membership.roomCode);
    if (!room) return;

    io.to(room.hostSocketId).emit('stream:stopped');
  });

  socket.on('disconnect', () => {
    leaveCurrentRoom(socket, 'disconnected');
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(
    `ScreenCast LAN server running on port ${PORT} (STRICT_SAME_NETWORK=${STRICT_SAME_NETWORK})`
  );
});
